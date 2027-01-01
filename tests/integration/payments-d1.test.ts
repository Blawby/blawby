import { PLATFORM_MESSAGE_AUTHOR_KIND } from '../../shared/messages-contract.ts'
import { OPEN_TERMS, OPEN_TERMS_JSON } from './support/booking-terms.ts'
import { publishedCatalogResponse } from './support/stripe-published-catalog.ts'
import assert from 'node:assert/strict'
import { nameConversationBooking } from './support/booking-state.ts'
import { captureEvents } from './support/events.ts'
import { PAYMENTS_FEE_REFUND_TERMS_VERSION, PAYMENTS_FEE_TERMS_VERSION } from '../../shared/billing-model.ts'
import { publishFinalizedVolumeRefunds, reconcilePaymentFeeCredits } from '../../server/domain/payments/refund-fees.ts'
import { paymentsBillingBasis } from '../../server/domain/payments/fx.ts'
import test, { type TestContext } from 'node:test'
import Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { Miniflare } from 'miniflare'
import { bindDatabaseEvents, executeBatch } from '../../server/db/index.ts'
import { preparePostLoginRoute } from '../../server/utils/post-login-routing.ts'
import { claimSessionCapacity, listBookableSessions, setProductBookingConfig } from '../../server/utils/availability.ts'
import { createProductBooking, preparePublicTimedQuote } from '../../server/domain/product-bookings.ts'
import publicBookingRoute from '../../server/api/public/products/[slug]/book.post.ts'
import publicOrderRoute from '../../server/api/public/orders/index.post.ts'
import publicMembershipRoute from '../../server/api/public/memberships/index.post.ts'
import { paymentPayoutExport, payoutFilters, paymentPayouts, preparePaymentPerformance, preparePaymentTransactions, paymentTransactionDestination } from '../../server/domain/payments/earnings.ts'
import { projectStripeConnectedAccount, requireStripeCheckoutAcceptance, reserveStripeConnectedAccount, servicedStripeAccountsQuery, type ServicedStripeAccount } from '../../server/utils/stripe-connect.ts'
import { H3Event } from 'h3'
import { prepareAccountBookingScreen } from '../../server/utils/account-booking-screen.ts'
import { readInsightsPage } from '../../server/domain/insights.ts'
import { monthsChart } from '../../server/utils/earnings-chart.ts'
import { earningsParts } from '../../shared/earnings-display.ts'
import { ingestStripeFeeReport, stripeFeeMinor, stripeFeeScaled } from '../../server/domain/payments/costs.ts'
import { buyerActivities, buyerPaymentActivityPath, claimCheckoutReturn, tokenHash } from '../../server/domain/payments/buyer.ts'
import { readBookingDeposit } from '../../server/domain/deposits.ts'
import { deleteDepositEntry, recordDepositEntry, sendDepositStatement, requestDepositReturn, setBookingDeposit } from '../../server/domain/deposit-changes.ts'
import { loadBuyerBookingDetails } from '../../server/utils/dashboard-booking-details.ts'
import { cancelBookingRequest, getGuestRequest, requestInsertQueries, threadPayloadForGuest } from '../../server/domain/requests.ts'
import { appendMessage, markConversationRead, readGuestConversation, resolveConversationAccess } from '../../server/domain/conversations.ts'
import { transferBookingGuestSeat } from '../../server/domain/conversation-participants.ts'
import { conversationPageFor } from './support/conversation-page.ts'
import { archiveConversation, listConversations } from '../../server/domain/guest-threads/repository.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { retainPaymentsForTenantDeletion } from '../../server/domain/payments/retention.ts'
import { recordPaymentUsage } from '../../server/domain/payments/usage.ts'
import { storeIntegration, readIntegration } from '../../server/utils/organization-integrations.ts'
import { releaseIntegration } from '../../server/utils/integration-release.ts'
import { hashPassword, symmetricEncrypt } from 'better-auth/crypto'
import { H3 } from 'nitro/h3'
import { createAuth } from '../../server/utils/auth.ts'
import paymentCancelRoute from '../../server/api/public/payments/[payment_id]/cancel.post.ts'
import paymentConfirmRoute from '../../server/api/public/payments/[payment_id]/confirm.post.ts'
import paymentHandoffRoute from '../../server/api/public/payments/[payment_id].get.ts'
import paymentReturnRoute from '../../server/api/public/payments/[payment_id]/return.post.ts'
import { createStay, deleteSessionPayment, dispatchStayCheckoutDeadlines, getStay, readHomeCalendar, recordSessionPayment, deleteStayPayment, recordStayPayment, requestStayMoney, updateStay } from '../../server/domain/stays.ts'
import { prepareToday } from '../../server/domain/today.ts'
import bookingReceiptRoute from '../../server/api/public/booking-requests/[conversation_id].get.ts'
import { createReplayableReservationCancelToken, hashReservationCancelToken } from '../../server/utils/reservation-cancel-token.ts'
import { getStripe } from '../../server/utils/billing.ts'
import { executeGuestThreadOperation } from '../../server/domain/guest-threads/operations.ts'
import { moveBooking } from '../../server/domain/guest-threads/booking-changes.ts'
import { approveRefundAuthorization, executeRefund, paymentSummary, readPaymentDetails, refundPayment, reconcileRefundState, requestRefundAuthorization, requirePayment } from '../../server/domain/payments/index.ts'
import { paymentApplicationFee } from '../../server/domain/payments/fee-treatment.ts'
import { canRetryGuestVisitRefund } from '../../server/domain/payments/visit-refund.ts'
import { paymentDisplay, paymentDisplayLines, paymentRefundsDisplay } from '../../shared/payment-display.ts'
import { completePaymentReturn, reviewPayment, confirmPayment, paymentHandoff, preparePaymentReturn, requireClaimedPayment } from '../../server/domain/payments/intent.ts'
import { reconcilePaymentIntent, processPaymentEvent } from '../../server/domain/payments/events.ts'
import { rentReviewKey, rentState, writeRentSetting } from '../../server/domain/rent-settings.ts'
import { prepareScheduledGuestMessageList, type ScheduledGuestMessageRow } from '../../server/domain/guest-messaging.ts'
import { sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { configureRentReminders, rentReminderMessage, rentReminderPrefix, unsubscribeRentReminders } from '../../server/domain/rent-reminders.ts'
import { inviteRentAutopay, openStayRentInvoice, readRentRequestPage, scheduleStayInstallments, refreshRentAutopay, stopRentAutopay } from '../../server/domain/payments/installments.ts'
import { moneyRequest, readStayMoney, readUnpaid, readUnpaidRow, sessionBalance, writeExistingPaymentTasks } from '../../server/domain/unpaid.ts'
import { createOrderCheckout, fulfillOrder, markOrderReady, quoteOrder, readOrder, saveShippingZone, type OrderRecord } from '../../server/domain/goods.ts'
import listOrdersRoute from '../../server/api/dashboard/orders/index.get.ts'
import fulfillOrderRoute from '../../server/api/dashboard/orders/[order_id]/fulfill.post.ts'
import orderReadyRoute from '../../server/api/dashboard/orders/[order_id]/ready.post.ts'
import publicOrderReceiptRoute from '../../server/api/public/orders/[activity_id].get.ts'
import accountScreenRoute from '../../server/api/account/screen.get.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { purchaseScreenEndpoint } from '../../shared/catalog-routes.ts'
import buyerPurchaseRoute from '../../server/api/account/bookings/[booking_type]/[record_id].get.ts'
import readConversationRoute from '../../server/api/messages/[conversation_id].get.ts'
import { executeMcpToolCall } from '../../server/utils/mcp-tools/index.ts'
import { mcpFinancialApprovalErrorResult } from '../../server/utils/mcp-financial-handoff.ts'
import { handlePaymentsTools } from '../../server/utils/mcp-tools/payments.ts'
import { NOT_HANDLED } from '../../server/utils/mcp-tools/execution.ts'
import { joinedMemberPrincipal, resolveOrganizationMembership } from '../../server/utils/member-access.ts'
import { getTask, taskViewer } from '../../server/domain/tasks.ts'
import { getRequestDataMetrics, instrumentD1 } from '../../server/utils/request-metrics.ts'
import { openPaymentReturnDocument, paymentReturnDocumentGuard, sealPaymentReturnDocument } from '../../server/utils/payment-return-document.ts'
import type { McpOrganizationContext } from '../../server/utils/mcp-auth.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { applySchema } from './support/schema.ts'
const INSIGHTS_ORDERS_EXPECTED = { orders: '2', customers: '1', captured: '$200', refunded: '$100', net_collected: '$100' }
const INSIGHTS_ORDERS_SOURCES_EXPECTED = [['Unattributed', '2', '$100']]
const ORG = 'payments-org', NOW = '2026-10-01T00:00:00.000Z'
async function boot(){
 const runtime=new Miniflare({workers:[{config:{name:'payments-proof',compatibilityDate:'2024-11-01',manifest:{mainModule:'index.mjs',modules:{'index.mjs':{type:'esm',contents:'export class Hub { fetch(){return new Response(null,{status:204})} } export default {fetch(){return new Response("ok")}}'}}},exports:{Hub:{type:'durable-object',storage:'sqlite'}},env:{DB:{type:'d1'},ORGANIZATION_CACHE:{type:'kv'},GUEST_INBOX_HUBS:{type:'durable-object',worker:'payments-proof',exportName:'Hub'}}}}]})
 const db=await runtime.getD1Database('DB')
 try {
 await applySchema(db)
 // A business taking payments is billed for them on its plan's Stripe customer, and the platform site records what it billed.
 await db.prepare(`INSERT INTO organization(id,name,slug,subdomain,settings_json,theme_id,default_currency,status,onboarding_status,url_structure,vertical,updated_at, timezone, "stripeCustomerId") VALUES(?,'Payments','payments','payments','{}','theme','USD','active','complete','flat','experience',?, 'America/New_York','cus_operating')`).bind(ORG,NOW).run()
 await db.prepare(`INSERT INTO organization(id,name,slug,subdomain,settings_json,theme_id,default_currency,status,onboarding_status,url_structure,vertical,updated_at,timezone) VALUES('platform','Blawby','platform','blawby','{}','blawby-theme-v1','USD','active','complete','flat','agency',?,'America/Los_Angeles')`).bind(NOW).run()
 await db.prepare("INSERT INTO organization_locales(id,organization_id,locale,is_source,status) VALUES('payments-en',?,'en',1,'published')").bind(ORG).run()
 for(const id of ['guest','verified','other'])await db.prepare("INSERT INTO user(id,name,email,emailVerified,isAnonymous) VALUES(?,?,?,1,?)").bind(id,id,`${id}@example.com`,Number(id==='guest')).run()
 await db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('service','product',?,'Consultation','consultation','guest','guest')").bind(ORG).run()
 await db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('variant',?,'product','Hour','guest','guest')").bind(ORG).run()
 // Held online by its provider, in the provider's own hours.
 await db.prepare("INSERT INTO user(id,name,email,emailVerified) VALUES('host','Host','host@example.com',1)").run()
 await db.prepare("INSERT INTO member(id,organizationId,userId,role,createdAt) VALUES('host-member',?,'host','member',1)").bind(ORG).run()
 await db.prepare(`INSERT INTO member_scheduling(member_id, organization_id, public_name, public_approved, timezone, weekly_json, time_off_json, updated_at, updated_by) VALUES('host-member',?,'Attorney Host',1,'America/New_York','[{"weekday":0,"start":"00:00","end":"23:59"},{"weekday":1,"start":"00:00","end":"23:59"},{"weekday":2,"start":"00:00","end":"23:59"},{"weekday":3,"start":"00:00","end":"23:59"},{"weekday":4,"start":"00:00","end":"23:59"},{"weekday":5,"start":"00:00","end":"23:59"},{"weekday":6,"start":"00:00","end":"23:59"}]','[]',?,'host')`).bind(ORG,NOW).run()
 await db.prepare("INSERT INTO product_booking_configs(product_id,organization_id,unit,duration_minutes,default_capacity,confirmation_mode,held_online,scheduling_mode,assigned_member_id,online_payment_required,created_by,updated_by) VALUES('product',?,'slot',60,1,'review',1,'provider','host-member',1,'guest','guest')").bind(ORG).run()
 await db.prepare("INSERT INTO product_sessions(id,organization_id,product_id,timezone,starts_at,ends_at,capacity,status,created_by,updated_by) VALUES('session',?,'product','America/New_York','2099-10-01T13:00:00.000Z','2099-10-01T14:00:00.000Z',1,'scheduled','guest','guest')").bind(ORG).run()
 const events = captureEvents()
 const env={...await runtime.getBindings<CloudflareEnv>(),DB:db,EVENTS:events.binding,EMAIL_REPLY_DOMAIN:'reply.proof.example',BETTER_AUTH_URL:'https://proof.example',BETTER_AUTH_SECRET:'local-proof-secret-long-enough-for-auth',NUXT_PUBLIC_PLATFORM_DOMAIN:'https://proof.example'} as CloudflareEnv
 bindDatabaseEvents(db, env)
 return {db,runtime,env,events}
 }catch(error){await runtime.dispose();throw error}
}
async function payable(db:D1Database,id:string,expires='2099-09-30T00:00:00.000Z'){
 await db.prepare("INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,currency,amount,price_snapshot_json,created_at,updated_at) VALUES(?,?,'guest','acct_seller',0,'booking','USD',10000,?,?,?)").bind(id,ORG,JSON.stringify({title:'Consultation',tax_code:null,price:{unit_amount:10000,currency:'USD',tax_behavior:'exclusive'},quantity:1,automatic_tax:false,method_configuration_id:'pmc_seller',product_id:'product',variant_id:'variant',session_id:'session',policy:{...OPEN_TERMS,payment:{basis:'per_guest',unit_amount:10000,currency:'USD',tax_behavior:'exclusive',min_party_size:null}},answers:[]}),NOW,NOW).run()
 await db.prepare("UPDATE payments SET stripe_payment_intent_id=?,idempotency_key=?,return_token='test-return-proof',checkout_expires_at=? WHERE id=?").bind(`pi_${id}`,`checkout:${id}`,expires,id).run()
 await db.prepare("INSERT INTO payment_checkout_holds(id,organization_id,product_id,variant_id,price_id,session_id,buyer_user_id,payment_id,quantity,amount,currency,starts_at,ends_at,status,expires_at,created_at) VALUES(?,?,'product','variant','price','session','guest',?,1,10000,'USD','2099-10-01T13:00:00.000Z','2099-10-01T14:00:00.000Z','active',?,?)").bind(`h:${id}`,ORG,id,expires,NOW).run()
}

/**
 * The dining room's tables as their booking setup leaves them: one table product at the location,
 * a deposit of $100 charged once per booking, and one 2099 seating with room for one party.
 */
const TABLE_TERMS = { ...OPEN_TERMS, payment: { basis: 'per_booking', unit_amount: 10000, currency: 'USD', tax_behavior: 'exclusive', min_party_size: null } }
async function diningTables(db: D1Database) {
 await db.prepare("INSERT INTO business_locations(id,organization_id,slug,title,status,timezone,opening_hours) VALUES('dining',?,'dining','Dining','active','UTC',?)").bind(ORG, JSON.stringify({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })).run()
 await db.batch([
  db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('table','tables',?,'Dining tables','tables','host','host')").bind(ORG),
  db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('table-variant',?,'tables','Table','host','host')").bind(ORG),
  db.prepare("INSERT INTO prices(id,organization_id,product_variant_id,currency,unit_amount,tax_behavior,created_by,updated_by) VALUES('table-price',?,'table-variant','USD',10000,'exclusive','host','host')").bind(ORG),
  db.prepare("INSERT INTO product_locations(organization_id,product_id,location_id,active,published,created_by,updated_by) VALUES(?,'tables','dining',1,1,'host','host')").bind(ORG),
  db.prepare("INSERT INTO product_booking_configs(product_id,organization_id,unit,duration_minutes,seating_interval_minutes,default_capacity,confirmation_mode,held_online,scheduling_mode,assigned_member_id,online_payment_required,payment_basis,created_by,updated_by) VALUES('tables',?,'slot',120,30,1,'instant',0,'business','host-member',1,'per_booking','host','host')").bind(ORG),
  db.prepare("INSERT INTO product_sessions(id,organization_id,product_id,location_id,timezone,starts_at,ends_at,capacity,status,created_by,updated_by) VALUES('seating',?,'tables','dining','UTC','2099-10-01T13:00:00.000Z','2099-10-01T15:00:00.000Z',1,'scheduled','host','host')").bind(ORG),
 ])
}
const seatingRemaining = async (db: D1Database) => db.prepare("SELECT s.capacity - COALESCE((SELECT SUM(b.party_size) FROM bookings b WHERE b.product_session_id = s.id AND b.status IN ('pending','confirmed')), 0) AS remaining FROM product_sessions s WHERE s.id = 'seating'").first<number>('remaining')

/** A table booked with its deposit captured: the guest's request, the deposit Stripe charged, and the booking it made. */
async function paidTable(db: D1Database, env: CloudflareEnv, key: string, terms: object = TABLE_TERMS) {
 const opening = { id: `${key}-request`, kind: 'booking' as const, organization_id: ORG, location_id: 'dining', user_id: 'verified', booking_id: null, payload: { ...threadPayloadForGuest({ name: 'Verified', email: 'verified@example.com', phone: '+12025550123' }), cancellation: { token_hash: `${key}-token-hash`, expires_at: '2100-01-01T00:00:00.000Z', used_at: null } }, created_at: NOW }
 await db.batch(requestInsertQueries(opening).map(write => db.prepare(write.query).bind(...write.params)))
 const booking = await claimSessionCapacity(db, { websiteSource: null, policyJson: JSON.stringify(terms), env, organizationId: ORG, productId: 'tables', sessionId: 'seating', productVariantId: 'table-variant', partySize: 1, userId: 'verified' })
 await nameConversationBooking(db, opening.id, booking.bookingId)
 await db.prepare("INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,location_id,currency,amount,tax_amount,captured_amount,stripe_payment_intent_id,stripe_charge_id,price_snapshot_json,created_at,updated_at) VALUES(?,?,'verified','acct_seller',0,'booking',?,'dining','USD',10000,500,10500,?,?,?,?,?)")
  .bind(key, ORG, booking.bookingId, `pi_${key}`, `ch_${key}`, JSON.stringify({ title: 'Dining tables', tax_code: null, price: { unit_amount: 10000, currency: 'USD', tax_behavior: 'exclusive' }, quantity: 1, automatic_tax: false, method_configuration_id: 'pmc_seller', policy: terms }), NOW, NOW).run()
 await db.prepare("INSERT INTO payment_checkout_holds(id,organization_id,product_id,variant_id,price_id,session_id,location_id,timezone,buyer_user_id,conversation_id,payment_id,quantity,amount,currency,starts_at,ends_at,status,expires_at,created_at,converted_booking_id) VALUES(?,?,'tables','table-variant','table-price','seating','dining','UTC','verified',?,?,1,10000,'USD','2099-10-01T13:00:00.000Z','2099-10-01T15:00:00.000Z','converted','2100-01-01T00:00:00.000Z',?,?)").bind(`${key}-hold`, ORG, opening.id, key, NOW, booking.bookingId).run()
 return { id: opening.id, organizationId: ORG, kind: 'booking' as const, env, bookingId: booking.bookingId }
}

test('Standard asks Stripe to return its fee and Separate credits the rounded billed line only once', { timeout: 120_000 }, async t => {
 const { db, runtime, env: base, events } = await boot()
 try {
  const env = stripeEnv(base)
  const account = 'acct_seller'
  const paymentRow = db.prepare(`INSERT INTO payments (id,organization_id,stripe_account_id,livemode,subject_type,currency,amount,captured_amount,stripe_payment_intent_id,stripe_charge_id,price_snapshot_json,created_at,updated_at)
    VALUES(?,?,?,0,'booking','USD',?,?,?,?,?,?,?)`)
  for (const [id, mode, amount] of [['standard', 'standard', 1000], ['older', 'standard', 1000], ['separate-a', 'separate', 50], ['separate-b', 'separate', 50]] as const) {
   await paymentRow.bind(id, ORG, account, amount, amount, `pi_${id}`, `ch_${id}`,
    JSON.stringify({ title: 'Stay', fee_mode: mode, fee_terms_version: id === 'older' ? '2026-12-21' : PAYMENTS_FEE_TERMS_VERSION }), NOW, NOW).run()
  }
  const at = Date.parse(NOW) / 1000
  for (const id of ['separate-a', 'separate-b']) {
   await db.prepare(`INSERT INTO usage_events(id,organization_id,resource,source,provider,quantity,unit,idempotency_key,metadata_json,payment_id,billing_basis_json,provider_occurred_at)
     VALUES(?,?,'captured_volume','payments','stripe',50,'USD',?,?,?,?,?)`).bind(id, ORG, id,
     JSON.stringify({ customer: 'cus_operating', subscription: 'sub_billing', price: 'price_volume', metered_at: at, rate: '0.014' }),
     id, JSON.stringify(paymentsBillingBasis(50, 'USD')), NOW).run()
  }
  let finalized = false
  const refunds = new Map<string, Stripe.Refund>()
  const feeReceipts: Array<{ id: string; amount: number; currency: string; fee: string }> = []
  const linkedFeeAdjustments: Array<{ source: string; net: number; currency: string; reporting_category: string }> = []
  const flags = new Map<string, string | null>()
  const billingCredits: Stripe.CustomerBalanceTransaction[] = []
  const invoice = { id: 'in_volume', livemode: false, status: 'paid', parent: { subscription_details: { subscription: 'sub_billing' } } } as Stripe.Invoice
  const line = { id: 'il_volume', amount: 1, quantity: 100, currency: 'usd', period: { start: at - 60, end: at + 60 }, pricing: { price_details: { price: 'price_volume' } } }
  const rentLine = { ...line, id: 'il_rent', amount: 10, pricing: { price_details: { price: 'price_rent' } } }
  const list = (data: unknown[]) => Response.json({ object: 'list', has_more: false, data })
  const originalFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(request instanceof Request ? request.url : String(request))
   if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
   const body = new URLSearchParams(String(init?.body))
   if (url.pathname === '/v1/refunds') {
    if (init?.method !== 'POST') return list([...refunds.values()].filter(refund => refund.charge === url.searchParams.get('charge')))
    const intent = body.get('payment_intent')!
    flags.set(intent, body.get('refund_application_fee'))
    const id = intent.replace('pi_', 're_')
    const refund = { id, amount: Number(body.get('amount')), status: 'succeeded', created: at, currency: 'usd',
      charge: intent.replace('pi_', 'ch_'), payment_intent: intent, livemode: false, metadata: { blawby_refund_id: body.get('metadata[blawby_refund_id]')! } } as Stripe.Refund
    refunds.set(id, refund)
    if (body.get('refund_application_fee') === 'true') feeReceipts.push({ id: 'fr_native', amount: 5, currency: 'usd', fee: 'fee_standard' })
    return Response.json(refund)
   }
   if (url.pathname.startsWith('/v1/refunds/')) return Response.json(refunds.get(url.pathname.split('/').at(-1)!))
   if (url.pathname === '/v1/balance_transactions') return list(linkedFeeAdjustments.filter(entry => entry.source === url.searchParams.get('source')))
   if (url.pathname === '/v1/application_fees') return list([{ id: 'fee_standard', account, application: 'ca_blawby', charge: 'ch_standard', livemode: false, amount: 14, currency: 'usd' }])
   if (url.pathname === '/v1/application_fees/fee_standard/refunds' && init?.method === 'GET') return list(feeReceipts)
   if (url.pathname === '/v1/invoices') return list(finalized ? [invoice] : [])
   if (url.pathname === '/v1/invoices/in_volume/lines') return list([line, rentLine])
   if (url.pathname === '/v1/customers/cus_operating/balance_transactions') {
    if (init?.method !== 'POST') return list(billingCredits)
    const entry = { id: `cbtxn_${billingCredits.length}`, amount: Number(body.get('amount')), currency: 'usd', customer: 'cus_operating',
     type: 'adjustment', created: at + 120, livemode: false, metadata: { blawby_payment_id: body.get('metadata[blawby_payment_id]')!, blawby_refund_id: body.get('metadata[blawby_refund_id]')! } } as Stripe.CustomerBalanceTransaction
    billingCredits.push(entry)
    return Response.json(entry)
   }
   throw new Error(`Unexpected Stripe financial request ${url.pathname}`)
  })
  const stripe = getStripe(env)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  const update = async (payment: string, id: string, amount: number, status: Stripe.Refund['status'], created = !refunds.has(id), requested = created) => {
   const failure = payment === 'standard' && status === 'failed' ? {
    failure_balance_transaction: { source: id, fee_details: [{ type: 'application_fee', application: 'ca_blawby', amount: 5, currency: 'usd' }] },
   } : {}
   const refund = { id, amount, status, created: at + refunds.size, charge: `ch_${payment}`, payment_intent: `pi_${payment}`, currency: 'usd', livemode: false, metadata: {}, ...failure } as Stripe.Refund
   refunds.set(id, refund)
   await processPaymentEvent(db, stripe, { id: `evt_${id}_${status}`, type: created ? 'refund.created' : 'refund.updated', request: requested ? { id: `req_${id}` } : null, account, livemode: false, data: { object: refund } } as unknown as Stripe.Event, env)
   await reconcilePaymentFeeCredits(db, stripe, env, await requirePayment(db, ORG, payment))
  }
  const standard = await requirePayment(db, ORG, 'standard')
  await executeRefund(db, stripe, standard, 333, 'approved:sample', null, null, env)
  await executeRefund(db, stripe, standard, 333, 'approved:sample', null, null, env)
  await executeRefund(db, stripe, await requirePayment(db, ORG, 'older'), 1000, 'approved:older', null, null, env)
  assert.deepEqual([...flags], [['pi_standard', 'true'], ['pi_older', null]])
  await reconcilePaymentFeeCredits(db, stripe, env, standard)
  assert.deepEqual(JSON.parse((await requirePayment(db, ORG, 'standard')).fee_returns_json!), { count: 1, amounts: [{ currency: 'USD', amount: 5 }] })
  await update('standard', 're_standard', 333, 'failed')
  assert.equal(await db.prepare("SELECT refunded_amount FROM payments WHERE id='standard'").first('refunded_amount'), 0)
  assert.deepEqual(JSON.parse((await requirePayment(db, ORG, 'standard')).fee_returns_json!), { count: 2, amounts: [] })
  assert.equal((await requirePayment(db, ORG, 'older')).fee_returns_json, null)
  feeReceipts.push({ id: 'fr_replacement', amount: 9, currency: 'usd', fee: 'fee_standard' })
  linkedFeeAdjustments.push({ source: 're_standard', net: 5, currency: 'usd', reporting_category: 'fee' })
  await update('standard', 're_standard_replacement', 1000, 'succeeded')
  await reconcilePaymentFeeCredits(db, stripe, env, standard)
  assert.deepEqual(JSON.parse((await requirePayment(db, ORG, 'standard')).fee_returns_json!), { count: 4, amounts: [{ currency: 'USD', amount: 14 }] })

  await update('separate-a', 're_pending', 20, 'pending')
  await update('separate-a', 're_automatic', 1, 'succeeded', true, false)
  assert.equal(await db.prepare("SELECT voluntary_refund FROM payment_refunds WHERE stripe_refund_id='re_automatic'").first('voluntary_refund'), 0)
  await update('separate-a', 're_automatic', 1, 'canceled')
  await update('separate-a', 're_a', 30, 'succeeded')
  await update('separate-b', 're_b', 50, 'succeeded')
  // A refund made in Stripe is of the moment Stripe made it, not the one its event was read.
  assert.equal(await db.prepare("SELECT created_at FROM payment_refunds WHERE stripe_refund_id='re_b'").first('created_at'), new Date(refunds.get('re_b')!.created * 1000).toISOString())
  // So is one asked for here.
  assert.equal(await db.prepare("SELECT created_at FROM payment_refunds WHERE stripe_refund_id='re_standard'").first('created_at'), new Date(refunds.get('re_standard')!.created * 1000).toISOString())
  assert.equal(billingCredits.length, 0)
  while (events.take('payment.financial')) { /* The successful refund was already recorded. */ }
  finalized = true
  await publishFinalizedVolumeRefunds(env, stripe, invoice)
  assert.equal(events.pending.filter(event => event.body.type === 'payment.financial').length, 2)
  for (const id of ['separate-b', 'separate-a', 'separate-a']) {
   await reconcilePaymentFeeCredits(db, stripe, env, await requirePayment(db, ORG, id))
  }
  assert.deepEqual(billingCredits.map(row => row.amount), [-1])
  assert.deepEqual(JSON.parse((await requirePayment(db, ORG, 'separate-a')).fee_returns_json!), { amounts: [{ currency: 'USD', amount: 1 }] })
  assert.equal((await requirePayment(db, ORG, 'separate-b')).fee_returns_json, null)
  await update('separate-a', 're_pending', 20, 'failed')
  await update('separate-a', 're_a', 30, 'failed')
  await update('separate-a', 're_replacement', 50, 'succeeded')
  assert.deepEqual(billingCredits.map(row => row.amount), [-1])

  // $1 of rent and a $2 deposit: the refund the business made returns rent alone, and the deposit another refund returned takes nothing from its fee.
  await db.batch([
   db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','fee-home',?,'Fee home','fee-home','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('fee-variant',?,'fee-home','Night','host','host')").bind(ORG),
   db.prepare(`INSERT INTO bookings(id,organization_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,deposit_minor,currency)
     VALUES('fee-stay',?,'fee-home','fee-variant','2026-12-14','2026-12-16','UTC',1,1,0,0,'confirmed','{}',100,200,'USD')`).bind(ORG),
   paymentRow.bind('move-in', ORG, account, 300, 300, 'pi_move-in', 'ch_move-in', JSON.stringify({ title: 'Move-in costs', fee_mode: 'separate', fee_terms_version: PAYMENTS_FEE_TERMS_VERSION,
    request: { covers: [{ kind: 'rent', period_start: null, label: 'Balance', amount_minor: 100 }, { kind: 'deposit', period_start: null, label: 'Security deposit', amount_minor: 200 }] } }), NOW, NOW),
   db.prepare("UPDATE payments SET subject_id='fee-stay' WHERE id='move-in'"),
   db.prepare(`INSERT INTO offline_payments(id,organization_id,booking_id,amount_minor,currency,method,paid_on,purpose,payment_id,idempotency_key,created_at,created_by)
     VALUES('fee-deposit',?,'fee-stay',200,'USD','blawby_payment',?,'deposit','move-in','deposit-payment:move-in',?,'stripe')`).bind(ORG, NOW.slice(0, 10), NOW),
   db.prepare(`INSERT INTO usage_events(id,organization_id,resource,source,provider,quantity,unit,idempotency_key,metadata_json,payment_id,billing_basis_json,provider_occurred_at)
     VALUES('move-in',?,'captured_volume','payments','stripe',100,'USD','move-in',?,'move-in',?,?)`).bind(ORG,
    JSON.stringify({ customer: 'cus_operating', subscription: 'sub_billing', price: 'price_rent', metered_at: at, rate: '0.014' }), JSON.stringify(paymentsBillingBasis(100, 'USD')), NOW),
  ])
  await update('move-in', 're_rent', 50, 'succeeded')
  await update('move-in', 're_rest', 150, 'succeeded', true, false)
  assert.equal((await readBookingDeposit(db, ORG, 'fee-stay'))!.returned_minor, 100)
  billingCredits.length = 0
  await reconcilePaymentFeeCredits(db, stripe, env, await requirePayment(db, ORG, 'move-in'))
  assert.deepEqual(billingCredits.map(row => row.amount), [-5])
  assert.deepEqual(JSON.parse((await requirePayment(db, ORG, 'move-in')).fee_returns_json!), { amounts: [{ currency: 'USD', amount: 5 }] })
  // Stripe already says the rest of the deposit went back, and its success is not saved yet: it earns no credit before or after.
  await update('move-in', 're_deposit', 40, 'pending')
  refunds.get('re_deposit')!.status = 'succeeded'
  await reconcilePaymentFeeCredits(db, stripe, env, await requirePayment(db, ORG, 'move-in'))
  assert.deepEqual(billingCredits.map(row => row.amount), [-5])
  await update('move-in', 're_deposit', 40, 'succeeded')
  assert.equal((await readBookingDeposit(db, ORG, 'fee-stay'))!.returned_minor, 140)
  assert.deepEqual(billingCredits.map(row => row.amount), [-5])
 } finally {
  await runtime.dispose()
 }
})

test('guest table cancellation refunds until 24 hours before the start, through Stripe full remaining refund for both buyer and token credentials, and never returns a non-refundable deposit', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', STRIPE_SECRET_KEY: 'sk_test_local_boundary' }
  await diningTables(db)
  // Each cancellation frees the one seating for the next.
  for (const credential of ['buyer', 'token'] as const) {
   // A deposit the guest agreed is non-refundable (#2179) is kept even when they cancel in time.
   const kept = { ...TABLE_TERMS, payment: { ...TABLE_TERMS.payment!, prepayment: { unit_amount: 10000, basis: 'per_booking' as const, refundable: false } } }
   for (const policy of [{ name: 'early', now: '2099-09-30T13:00:00.000Z', refundable: true, terms: TABLE_TERMS }, { name: 'late', now: '2099-09-30T13:00:00.001Z', refundable: false, terms: TABLE_TERMS },
    { name: 'kept', now: '2099-09-30T13:00:00.000Z', refundable: false, terms: kept }]) {
    const key = `${credential}-${policy.name}`
    const paid = await paidTable(db, env, key, policy.terms)
    const input = { ...paid, ...(credential === 'buyer' ? { buyerUserId: 'verified' } : { tokenHash: `${key}-token-hash` }), now: policy.now }
    const originalFetch = globalThis.fetch
    const refundKey = `guest-cancelled-booking:${paid.bookingId}`
    const replay = credential === 'token' && policy.refundable
    let earlierRefundId: string | null = null
    const metadataRequests: string[] = []
    const fetchMock = t.mock.method(globalThis, 'fetch', async (request, init) => {
     const url = new URL(request instanceof Request ? request.url : String(request))
     if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
     assert.equal(new Headers(init?.headers).get('stripe-account'), 'acct_seller')
     if (url.pathname === '/v1/refunds' && init?.method === 'POST') {
      const params = new URLSearchParams(String(init.body))
      assert.equal(params.get('payment_intent'), `pi_${key}`)
      assert.equal(params.has('amount'), false)
      assert.equal(new Headers(init.headers).get('idempotency-key'), `krabiclaw-refund:${key}:${refundKey}`)
      const field = params.has('metadata[blawby_refund_id]') ? 'blawby_refund_id' : 'krabiclaw_refund_id'
      const sentId = params.get(`metadata[${field}]`)
      assert.ok(sentId)
      metadataRequests.push(field)
      if (replay && earlierRefundId === null) {
       earlierRefundId = sentId
       return Response.json({ error: { type: 'invalid_request_error', message: 'Stripe refund response unavailable' } }, { status: 400 })
      }
      if (replay) assert.equal(sentId, earlierRefundId)
      return Response.json({ id: `re_${key}`, object: 'refund', created: Math.floor(Date.now() / 1000), amount: 10500, currency: 'usd', status: 'succeeded', payment_intent: `pi_${key}`, reason: 'requested_by_customer', metadata: { [field]: sentId } })
     }
     assert.equal(init?.method, 'GET')
     assert.equal(url.pathname, `/v1/charges/ch_${key}`)
     return Response.json({ id: `ch_${key}`, object: 'charge', livemode: false, amount: 10500, amount_refunded: 10500, currency: 'usd', payment_intent: `pi_${key}`, billing_details: { email: 'verified@example.com' } })
    })
    try {
     assert.equal(await seatingRemaining(db), 0)
     if (replay) {
      await assert.rejects(() => cancelBookingRequest(db, input), /Stripe refund response unavailable/u)
      // Stripe refused it, so the payment page says it failed, and it can be asked for again.
      const { payment, refunds } = await readPaymentDetails(db, ORG, key)
      assert.deepEqual(refunds.map(refund => refund.status), ['failed'])
      assert.deepEqual(paymentDisplayLines(paymentDisplay(payment), paymentRefundsDisplay(refunds), 'en', 'UTC').map(line => line.label), ['Amount paid', 'Refund failed'])
      assert.equal(await canRetryGuestVisitRefund(db, { organizationId: ORG, bookingId: paid.bookingId, requestId: paid.id }), true)
     }
     assert.equal((await cancelBookingRequest(db, input))?.changed, !replay)
     assert.deepEqual(await db.prepare('SELECT status,cancellation_reason FROM bookings WHERE id=?').bind(paid.bookingId).first(), { status: 'cancelled', cancellation_reason: 'guest_cancelled' })
     assert.equal(await db.prepare("SELECT json_extract(payload_json,'$.cancellation.used_at') used_at FROM conversations WHERE id=?").bind(paid.id).first('used_at'), policy.now)
     assert.deepEqual(await db.prepare('SELECT refunded_amount FROM payments WHERE id=?').bind(key).first(), { refunded_amount: policy.refundable ? 10500 : 0 })
     assert.deepEqual((await db.prepare('SELECT amount,status,created_by FROM payment_refunds WHERE payment_id=?').bind(key).all()).results, policy.refundable ? [{ amount: 10500, status: 'succeeded', created_by: credential === 'buyer' ? 'verified' : null }] : [])
     assert.deepEqual(metadataRequests, !policy.refundable ? [] : replay ? ['blawby_refund_id', 'blawby_refund_id'] : ['blawby_refund_id'])
     assert.equal(await seatingRemaining(db), 1)
    } finally { fetchMock.mock.restore() }
   }
  }
 } finally { await runtime.dispose() }
})

test('a table deposit is the table price once, only for parties at its threshold, and a booking keeps the terms it was made with', { timeout: 120_000 }, async t => {
 t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = { ...bootEnv, BETTER_AUTH_URL: 'https://payments.proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
    STRIPE_SECRET_KEY: 'sk_live_mock', STRIPE_TEST_SECRET_KEY: 'sk_test_local_boundary', STRIPE_TEST_PUBLISHABLE_KEY: 'pk_test_mock', STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION: 'pmc_parent' } as CloudflareEnv
  await diningTables(db)
  // Tables for twenty, a $100 deposit from parties of six, and a seating tomorrow.
  const soon = new Date(Date.now() + 26 * 3_600_000)
  soon.setUTCMinutes(0, 0, 0)
  await db.batch([
   db.prepare("UPDATE product_booking_configs SET default_capacity=20,payment_min_party_size=6,deposit_minor=5000 WHERE product_id='tables'"),
   db.prepare("INSERT INTO product_publications(organization_id,product_id,published,created_by,updated_by) VALUES(?,'tables',1,'host','host')").bind(ORG),
   db.prepare("INSERT INTO product_sessions(id,organization_id,product_id,location_id,timezone,starts_at,ends_at,capacity,status,created_by,updated_by) VALUES('soon',?,'tables','dining','UTC',?,?,20,'scheduled','host','host')").bind(ORG, soon.toISOString(), new Date(soon.getTime() + 7_200_000).toISOString()),
  ])
  const event = (path: string) => new H3Event(Object.assign(new Request(`https://payments.proof.example${path}`), { runtime: { cloudflare: { env } } }))
  const counts = async () => db.prepare('SELECT (SELECT COUNT(*) FROM bookings) bookings,(SELECT COUNT(*) FROM conversations) requests,(SELECT COUNT(*) FROM payments) payments,(SELECT COUNT(*) FROM payment_checkout_holds) holds').first()

  // A party of six pays the deposit: the business's assistant cannot take that money and books nothing.
  const before = await counts()
  await assert.rejects(createProductBooking(event('/api/mcp'), { organizationId: ORG, slug: 'tables', financialWritesAllowed: false,
   operator: { userId: 'host', idempotencyKey: 'six', source: 'operator', externalReference: null, guestAcknowledgement: false },
   body: { guest_name: 'Six', guest_email: 'six@example.com', guest_phone: '+12025550123', product_session_id: 'soon', party_size: 6 } }),
  (error: HTTPError) => error.statusCode === 409 && (error.data as { code?: string }).code === 'financial_action_required')
  assert.deepEqual(await counts(), before)

  // A party of five books on the site without paying, told the deposit it would owe as a party of six: the price once, not per guest.
  const five = await createProductBooking(event('/api/public/products/tables/bookings'), { organizationId: ORG, slug: 'tables',
   body: { guest_name: 'Five', guest_email: 'five@example.com', guest_phone: '+12025550123', product_session_id: 'soon', party_size: 5, idempotency_key: 'five' } })
  assert.equal(five.status, 201, JSON.stringify(five.body))
  const booked = five.body.policy_summary as { heading: string; items: Array<{ id: string; text: string }> }
  assert.deepEqual(booked.items.map(item => item.id), ['cancellation', 'deposit', 'deposit_amount'])
  assert.match(booked.items[1]!.text, /\b6\b/u)
  assert.match(booked.items[2]!.text, /\$100\.00/u)
  assert.deepEqual(await db.prepare('SELECT COUNT(*) n FROM payments').first('n'), 0)

  const publicApp = new H3()
  publicApp.use(event => { event.context.organizationId = ORG })
  publicApp.post('/api/public/products/:slug/book', publicBookingRoute)
  let guestCookie = ''
  const bookFromSameGuest = (attempt: number) => publicApp.request(Object.assign(new Request('https://payments.proof.example/api/public/products/tables/book', {
   method: 'POST',
   headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.40', cookie: guestCookie },
   body: JSON.stringify({ guest_name: 'Repeat guest', guest_email: 'repeat@example.com', guest_phone: '+12025550123', product_session_id: 'soon', party_size: 1, idempotency_key: `repeat-${attempt}` }),
  }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
  const bookingsBeforeRepeat = await counts()
  for (let attempt = 1; attempt <= 5; attempt++) {
   const response = await bookFromSameGuest(attempt)
   assert.equal(response.status, 201, await response.clone().text())
   if (attempt === 1) {
    guestCookie = response.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ')
    assert.ok(guestCookie)
   }
  }
  const blocked = await bookFromSameGuest(6)
  assert.equal(blocked.status, 429)
  assert.deepEqual(await blocked.json(), { error: 'Too many requests. Please try again later.' })
  assert.deepEqual(await counts(), {
   ...bookingsBeforeRepeat,
   bookings: Number(bookingsBeforeRepeat?.bookings) + 5,
   requests: Number(bookingsBeforeRepeat?.requests) + 5,
  })

  // The configured demo business can start a real checkout for the projected next seating.
  await db.prepare("UPDATE organization SET subdomain='demo' WHERE id=?").bind(ORG).run()
  await db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('test-plan','business',?,'active',1)").bind(ORG).run()
  const reserved = await reserveStripeConnectedAccount(db, { organizationId: ORG, livemode: false, feeMode: 'separate' })
  await projectStripeConnectedAccount(db, { reservationId: reserved.id, organizationId: ORG, stripeAccountId: 'acct_seller', country: 'US', livemode: false, cardPaymentsStatus: 'active', cardPaymentsResolutions: [], requirements: [], stripeRefreshedAt: new Date().toISOString() })
  const realFetch = globalThis.fetch
  let intents = 0
  let methodConfigurationActive = true
  let refusedTaxReads = 0
  t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(request instanceof Request ? request.url : String(request))
   if (url.origin !== 'https://api.stripe.com') return realFetch(request, init)
   if (url.pathname === '/v2/core/accounts/acct_seller') return Response.json({ id: 'acct_seller', livemode: false, dashboard: 'express', identity: { country: 'US' }, defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'stripe' } }, configuration: { merchant: { capabilities: { card_payments: { status: 'active', status_details: [] } } } }, requirements: { entries: [] } })
   if (url.pathname === '/v1/payment_method_configurations') return Response.json({ data: [{ id: 'pmc_child', parent: 'pmc_parent', active: methodConfigurationActive }], has_more: false })
   if (url.pathname === '/v1/tax/settings') {
    if (methodConfigurationActive) return Response.json({ status: 'inactive' })
    refusedTaxReads++
    return Response.json({ error: { type: 'invalid_request_error', message: 'Tax settings unavailable' } }, { status: 400 })
   }
   if (url.pathname === '/v1/tax/registrations') return Response.json({ data: [] })
   if (url.pathname === '/v1/customers/cus_buyer/payment_methods') return Response.json({ error: { type: 'invalid_request_error', message: 'Saved cards unavailable' } }, { status: 400 })
   assert.equal(`${init?.method} ${url.pathname}`, 'POST /v1/payment_intents')
   assert.equal(new URLSearchParams(String(init?.body)).get('amount'), '10000')
   intents++
   return Response.json({ id: 'pi_table_deposit', client_secret: 'pi_table_deposit_secret', livemode: false })
  })
  const nextTime = new Date(soon.getTime() + 30 * 60_000).toISOString()
  const [session] = await listBookableSessions(db, { env, organizationId: ORG, productId: 'tables', fromInstant: nextTime, toInstant: new Date(Date.parse(nextTime) + 1).toISOString() })
  assert(session)
  const quotePlan = preparePublicTimedQuote({ query: '?', params: [ORG] }, { slug: 'tables', product_session_id: session.id, party_size: 6 })
  const quote = await quotePlan.read(env, ORG, await executeBatch(db, quotePlan.queries))
  assert(quote.unit === 'slot')
  assert.equal(quote.total_minor, 10_000)
  assert.equal(await db.prepare('SELECT id FROM product_sessions WHERE id=?').bind(session.id).first('id'), null)
  await t.test('inactive payment methods get the checkout setup action even when Stripe Tax rejects', async () => {
   methodConfigurationActive = false
   try {
    await assert.rejects(requireStripeCheckoutAcceptance(db, env, ORG), {
     statusCode: 409,
     statusMessage: 'One active connected payment configuration inheriting the Payments parent is required',
     data: { code: 'financial_action_required', dashboard_url: '/dashboard/payments/payments', missing: [] },
    })
    assert.equal(refusedTaxReads, 1)
   } finally { methodConfigurationActive = true }
  })
  await t.test('a signed-in buyer’s rejected saved-card read writes no checkout hold', async () => {
   await db.prepare("INSERT INTO stripe_connected_customers(user_id,stripe_account_id,livemode,stripe_customer_id,created_at) VALUES('verified','acct_seller',0,'cus_buyer',?)").bind(NOW).run()
   const password = 'CheckoutProof123!'
   await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES('checkout-credential','verified','credential','verified',?)").bind(await hashPassword(password)).run()
   const login = await createAuth(env).api.signInEmail({ body: { email: 'verified@example.com', password }, asResponse: true })
   assert.equal(login.status, 200)
   const token = login.headers.get('set-auth-token')
   assert(token)
   const request = new H3Event(Object.assign(new Request('https://payments.proof.example/api/public/products/tables/book', {
    headers: { authorization: `Bearer ${token}` },
   }), { runtime: { cloudflare: { env } } }))
   const before = await counts()
   await assert.rejects(createProductBooking(request, { organizationId: ORG, slug: 'tables',
    body: { guest_name: 'Verified', guest_email: 'verified@example.com', guest_phone: '+12025550123', product_session_id: session.id, party_size: 6, idempotency_key: 'saved-cards-refused' } }),
   { message: 'Saved cards unavailable' })
   assert.deepEqual(await counts(), before)
   assert.equal(intents, 0)
  })
  const paidInput = { organizationId: ORG, slug: 'tables',
   operator: { userId: 'host', idempotencyKey: 'six-paid', source: 'operator', externalReference: null, guestAcknowledgement: false },
   body: { guest_name: 'Six', guest_email: 'six@example.com', guest_phone: '+12025550123', product_session_id: session.id, party_size: 6 } }
  const paid = await createProductBooking(event('/api/dashboard/bookings'), paidInput)
  assert.equal(paid.status, 201, JSON.stringify(paid.body))
  assert.deepEqual(await db.prepare('SELECT h.session_id, h.quantity, h.amount, s.starts_at FROM payment_checkout_holds h JOIN product_sessions s ON s.id=h.session_id WHERE h.payment_id=?').bind(paid.body.payment_id).first(),
   { session_id: session.id, quantity: 6, amount: 10_000, starts_at: nextTime })

  // The business later asks two days' notice and caps parties at four.
  await setProductBookingConfig(db, { organizationId: ORG, productId: 'tables', actorId: 'host', env, patch: { advance_notice_minutes: 2880, party_size_max: 4 } })
  const replay = await createProductBooking(event('/api/dashboard/bookings'), paidInput)
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.deepEqual({ payment: replay.body.payment_id, claim: replay.body.purchase_claim, intents }, { payment: paid.body.payment_id, claim: paid.body.purchase_claim, intents: 1 })

  // The guest's receipt, read back through the business's receipt endpoint, still states the terms they booked.
  const app = new H3()
  app.use((event) => { event.context.organizationId = ORG })
  app.get('/api/public/booking-requests/:conversation_id', bookingReceiptRoute)
  const read = await app.request(Object.assign(new Request(`https://payments.proof.example/api/public/booking-requests/${String(five.body.conversation_id)}`, { headers: { authorization: `Bearer ${String(five.body.cancellation_token)}` } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
  assert.equal(read.status, 200, await read.clone().text())
  const receipt = (await read.json() as { booking: { guests: string; policy_summary: unknown; advance_notice_minutes: number | null; deposit: { status: string; lines: string[] } | null } }).booking
  assert.deepEqual([receipt.guests, receipt.policy_summary, receipt.advance_notice_minutes], ['5', booked, null])
  // The refundable deposit is the booking's own, apart from the deposit toward the price.
  assert.match(receipt.deposit!.status, /\$50\.00 not received yet/u)
  assert.match(receipt.deposit!.lines.join(), /directly to the business/u)
  // And they can still cancel it online tomorrow's seating, as the terms they booked allow.
  const cancelled = await cancelBookingRequest(db, { id: String(five.body.conversation_id), organizationId: ORG, kind: 'booking', now: new Date().toISOString(), env, tokenHash: await hashReservationCancelToken(String(five.body.cancellation_token)) })
  assert.equal(cancelled?.changed, true)
  assert.equal(await db.prepare('SELECT status FROM bookings WHERE id=?').bind(String(five.body.booking_id)).first('status'), 'cancelled')

 } finally { await runtime.dispose() }
})

test('a checkout thread stays out of Messages until payment creates its booking', { timeout: 120_000 }, async () => {
 const { db, runtime, env } = await boot()
 try {
  const provenance = { source: 'website', external_reference: null, actor_user_id: null, idempotency_key: 'checkout-key', fingerprint: 'checkout-fingerprint', guest_acknowledgement: true, creation_kind: 'checkout' as const, creation_status: 'confirmed' as const, followups_completed: false }
  await db.batch([
    db.prepare("INSERT INTO user(id,name,email,emailVerified) VALUES('owner-reader','Owner','owner-reader@example.com',1)"),
    db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('owner-reader-member',?,'owner-reader','owner')").bind(ORG),
  ])
  const opening = { id: 'checkout-request', kind: 'booking' as const, organization_id: ORG, location_id: null, user_id: 'verified', booking_id: null, payload: { ...threadPayloadForGuest({ name: 'Verified', email: 'verified@example.com' }), provenance }, created_at: NOW }
  await db.batch(requestInsertQueries(opening, undefined, { opening: 'Class for 1 guest', note: 'A note before paying' }).map(write => db.prepare(write.query).bind(...write.params)))
  const owner = async () => (await listConversations(db, ORG, { userId: 'owner-reader' })).map(row => row.id)
  const buyer = async () => (await listConversations(db, null, { userId: 'verified', buyerAudience: true })).map(row => row.id)
  assert.deepEqual([await owner(), await buyer()], [[], []])
  await nameConversationBooking(db, opening.id, (await claimSessionCapacity(db, { websiteSource: null, policyJson: OPEN_TERMS_JSON, env, organizationId: ORG, productId: 'product', sessionId: 'session', productVariantId: 'variant', partySize: 1, userId: 'verified' })).bookingId)
  assert.deepEqual([await owner(), await buyer()], [[opening.id], [opening.id]])
 } finally { await runtime.dispose() }
})

test('an advance notice closes a guest\'s own class cancellation at the notice, refunds until the longer of it and 24 hours, and no notice keeps cancellation open until the end', { timeout: 120_000 }, async t => {
 const HOUR = 3_600_000
 // [notice minutes, now relative to the start, cancelled, refunded]
 const cases: Array<[number | null, number, boolean, boolean]> = [[2880, -48 * HOUR - 1, true, true], [2880, -48 * HOUR + 1, false, false], [120, -24 * HOUR, true, true], [120, -12 * HOUR, true, false], [120, -2 * HOUR + 1, false, false], [null, 30 * 60_000, true, false]]
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', STRIPE_SECRET_KEY: 'sk_test_local_boundary' }
  // Every case books its own seat in the one class; a refused cancellation keeps its seat.
  await db.prepare("UPDATE product_sessions SET capacity=? WHERE id='session'").bind(cases.length).run()
  const startsAt = await db.prepare("SELECT starts_at FROM product_sessions WHERE id='session'").first<string>('starts_at')
  assert(startsAt)
  for (const [index, [notice, offset, open, refunded]] of cases.entries()) {
   const key = `notice-${index}`
   const opening = { id: `${key}-request`, kind: 'booking' as const, organization_id: ORG, location_id: null, user_id: 'verified', booking_id: null, payload: threadPayloadForGuest({ name: 'Verified', email: 'verified@example.com' }), created_at: NOW }
   await db.batch(requestInsertQueries(opening).map(write => db.prepare(write.query).bind(...write.params)))
   // The notice is part of the terms the guest booked under, frozen on the booking.
   const booking = await claimSessionCapacity(db, { websiteSource: null, policyJson: JSON.stringify({ ...OPEN_TERMS, advance_notice_minutes: notice }), env, organizationId: ORG, productId: 'product', sessionId: 'session', productVariantId: 'variant', partySize: 1, userId: 'verified' })
   await nameConversationBooking(db, opening.id, booking.bookingId)
   await payable(db, key)
   await db.prepare("UPDATE payments SET buyer_user_id='verified',subject_id=?,captured_amount=10000,stripe_payment_intent_id=?,stripe_charge_id=? WHERE id=?").bind(booking.bookingId, `pi_${key}`, `ch_${key}`, key).run()
   await db.prepare("UPDATE payment_checkout_holds SET buyer_user_id='verified',conversation_id=?,status='converted',converted_booking_id=? WHERE payment_id=?").bind(opening.id, booking.bookingId, key).run()
   const now = new Date(Date.parse(startsAt) + offset).toISOString()
   const originalFetch = globalThis.fetch
   let creations = 0
   const fetchMock = t.mock.method(globalThis, 'fetch', async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request))
    if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
    if (url.pathname === '/v1/refunds' && init?.method === 'POST') {
     creations++
     const params = new URLSearchParams(String(init.body))
     // A full remaining refund of the booking's own payment: Stripe decides what is left.
     assert.equal(params.get('payment_intent'), `pi_${key}`)
     assert.equal(params.has('amount'), false)
     return Response.json({ id: `re_${key}`, object: 'refund', created: Math.floor(Date.now() / 1000), amount: 10000, currency: 'usd', status: 'succeeded', payment_intent: `pi_${key}`, reason: 'requested_by_customer', metadata: { krabiclaw_refund_id: params.get('metadata[blawby_refund_id]') } })
    }
    return Response.json({ id: `ch_${key}`, object: 'charge', livemode: false, amount: 10000, amount_refunded: 10000, currency: 'usd', payment_intent: `pi_${key}`, billing_details: { email: 'verified@example.com' } })
   })
   try {
    const cancel = cancelBookingRequest(db, { id: opening.id, organizationId: ORG, kind: 'booking', now, env, buyerUserId: 'verified' })
    if (open) assert.equal((await cancel)?.changed, true)
    else await assert.rejects(cancel, (error: HTTPError) => error.statusCode === 409 && (error.data as { code?: string }).code === 'cancellation_closed' && error.message.includes(`closed ${notice === 2880 ? '2 days' : '2 hours'} before the start`))
    assert.deepEqual(await db.prepare('SELECT status,cancellation_reason FROM bookings WHERE id=?').bind(booking.bookingId).first(), open ? { status: 'cancelled', cancellation_reason: 'guest_cancelled' } : { status: 'pending', cancellation_reason: null })
    assert.equal(await db.prepare("SELECT json_extract(payload_json,'$.cancellation.used_at') used FROM conversations WHERE id=?").bind(opening.id).first('used'), open ? now : null)
    assert.deepEqual(await db.prepare('SELECT refunded_amount FROM payments WHERE id=?').bind(key).first(), { refunded_amount: refunded ? 10000 : 0 })
    assert.equal(creations, Number(refunded))
   } finally { fetchMock.mock.restore() }
  }
 } finally { await runtime.dispose() }
})

test('active and expired checkout records leave session capacity available until a booking claims it', { timeout: 120_000 }, async () => {
 const { db, runtime, env } = await boot()
 try {
  await payable(db, 'open')
  await payable(db, 'expired', '2000-01-01T00:00:00.000Z')
  const claim = () => claimSessionCapacity(db, { websiteSource: null, policyJson: OPEN_TERMS_JSON, env, organizationId: ORG, productId: 'product', sessionId: 'session', productVariantId: 'variant', partySize: 1 })
  const booking = await claim()
  assert.equal(await db.prepare('SELECT party_size FROM bookings WHERE id=?').bind(booking.bookingId).first('party_size'), 1)
  await assert.rejects(claim, /no longer has room/u)
  assert.deepEqual((await db.prepare('SELECT payment_id, status FROM payment_checkout_holds ORDER BY payment_id').all()).results, [
   { payment_id: 'expired', status: 'active' }, { payment_id: 'open', status: 'active' },
  ])
 } finally { await runtime.dispose() }
})

test('MCP paid booking cancellation and rejection hand off without preparing money, while dashboard approval completes once', { timeout: 120_000 }, async () => {
 for (const action of ['cancel', 'reject'] as const) {
  const { db, runtime, env: bootEnv } = await boot()
  try {
   const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', STRIPE_SECRET_KEY: 'sk_test_local_boundary' }
   await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('owner',?,'verified','owner')").bind(ORG).run()
   const opening = { id: 'paid-request', kind: 'booking' as const, organization_id: ORG, location_id: null, user_id: 'guest', booking_id: null, payload: threadPayloadForGuest({ name: 'Guest', email: 'guest@example.com' }), created_at: NOW }
   await db.batch(requestInsertQueries(opening).map(write => db.prepare(write.query).bind(...write.params)))
   const booking = await claimSessionCapacity(db, { websiteSource: null, policyJson: OPEN_TERMS_JSON, env, organizationId: ORG, productId: 'product', sessionId: 'session', productVariantId: 'variant', partySize: 1, userId: 'guest' })
   await nameConversationBooking(db, opening.id, booking.bookingId)
   await payable(db, 'paid')
   await db.prepare("UPDATE payments SET subject_id=?,captured_amount=10000,stripe_payment_intent_id='pi_paid',stripe_charge_id='ch_paid' WHERE id='paid'").bind(booking.bookingId).run()
   await db.prepare("UPDATE payment_checkout_holds SET conversation_id=?,status='converted',converted_booking_id=? WHERE payment_id='paid'").bind(opening.id,booking.bookingId).run()
   const input = { organizationId: ORG, threadId: opening.id, action, actorUserId: 'verified', idempotencyKey: 'same-request', env }
   const tables = ['bookings', 'conversations', 'messages', 'guest_thread_deliveries', 'payments', 'payment_checkout_holds', 'payment_authorizations', 'payment_refunds', 'usage_events']
   const before = await Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results))
   for (let retry = 0; retry < 2; retry++) {
    await assert.rejects(() => executeGuestThreadOperation(db, { ...input, financialWritesAllowed: false }), error => {
     assert(error instanceof HTTPError)
     assert.equal(error.statusCode,409)
     assert.equal(error.data?.code,'financial_action_required')
     const handoff = mcpFinancialApprovalErrorResult(error,env.NUXT_PUBLIC_PLATFORM_DOMAIN,error.statusMessage!)
     assert(handoff)
     assert.equal('structuredContent' in handoff, false)
     assert.deepEqual(JSON.parse(handoff.content[0]!.text), { status: 409, message: error.statusMessage, success: false, operation_completed: false, action_required: true, code: 'financial_action_required', dashboard_url: `https://proof.example/dashboard/payments/bookings/${booking.bookingId}` })
     assert.equal(handoff.isError,true)
     return true
    })
    assert.deepEqual(await Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results)), before)
   }
   let authorizationId = ''
   await assert.rejects(() => executeGuestThreadOperation(db,input), error => {
    assert(error instanceof HTTPError)
    const handoff = mcpFinancialApprovalErrorResult(error,env.NUXT_PUBLIC_PLATFORM_DOMAIN,error.statusMessage!)
    assert(handoff)
    const action = JSON.parse(handoff.content[0]!.text)
    assert.equal(action.operation_completed,false)
    assert.match(action.dashboard_url,/^https:\/\/proof\.example\/dashboard\/payments\/earnings\/refunds\/approve\?id=/u)
    authorizationId = new URL(action.dashboard_url).searchParams.get('id')!
    return true
   })
   assert.equal(await db.prepare('SELECT COUNT(*) n FROM payment_authorizations').first('n'),1)
   const principal = { organizationId: ORG, userId: 'verified', role: 'owner' }
   await approveRefundAuthorization(db,principal,authorizationId)
   const approvedInput = { ...input, financialAuthorizationId: authorizationId }
   const approvedState = await Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results))
   await assert.rejects(() => executeGuestThreadOperation(db,{...approvedInput,financialWritesAllowed:false}), error => {
    assert(error instanceof HTTPError)
    assert.equal(error.data?.code,'financial_action_required')
    return true
   })
   assert.deepEqual(await Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results)),approvedState)
   assert.equal((await executeGuestThreadOperation(db,approvedInput)).ok,true)
   assert.equal((await executeGuestThreadOperation(db,approvedInput)).ok,true)
   assert.equal(await db.prepare('SELECT status FROM bookings WHERE id=?').bind(booking.bookingId).first('status'),'cancelled')
   assert.equal(await db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND event_name=?").bind(opening.id,`booking.${action}`).first('n'),1)
   assert.equal(await db.prepare('SELECT COUNT(*) n FROM guest_thread_deliveries').first('n'),1)
   assert.equal(await db.prepare("SELECT status FROM payment_refunds WHERE payment_id='paid'").first('status'),'queued')
   assert.equal(await db.prepare('SELECT consumed_at FROM payment_authorizations WHERE id=?').bind(authorizationId).first('consumed_at')!==null,true)
  } finally { await runtime.dispose() }
 }
})
test('MCP financial reads return bounded reports and authenticated detail links without bank data, provider mappings, private notes or financial writes', { timeout: 120_000 }, async t => {
 const { db, runtime } = await boot()
 try {
  await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('report-owner',?,'verified','owner')").bind(ORG).run()
  await payable(db,'report')
  await db.prepare("UPDATE payments SET captured_amount=10000,refunded_amount=1000,price_snapshot_json=? WHERE id='report'").bind(JSON.stringify({title:'Original consultation',quantity:1,price:{unit_amount:10000,currency:'USD',type:'one_time',tax_behavior:'exclusive',provider_secret:'private-provider-value'},buyer_email:'private-buyer@example.test'})).run()
  await db.prepare("INSERT INTO payment_refunds(id,payment_id,idempotency_key,amount,reason,note,status,error,created_by,created_at,updated_at) VALUES('report-refund','report','private-retry-key',1000,'requested_by_customer','private-guest-note','succeeded','private-refund-diagnostic','other',?,?)").bind(NOW,NOW).run()
  await db.prepare("INSERT INTO usage_events(id,organization_id,payment_id,resource,unit,quantity,idempotency_key,provider_occurred_at,created_at,source) VALUES('report-usage',?,'report','stripe_cost','USD',100,'private-provider-source',?,?,'payments')").bind(ORG,NOW,NOW).run()
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('report-connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG,NOW,NOW).run()
  const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_URL:'https://proof.example', BETTER_AUTH_SECRET:'local-proof-secret-long-enough-for-auth', NUXT_PUBLIC_PLATFORM_DOMAIN:'https://proof.example', STRIPE_SECRET_KEY:'sk_test_local_boundary' }
  const membership = await resolveOrganizationMembership(env,{organizationId:ORG,userId:'verified'})
  assert(membership)
  const organization: McpOrganizationContext = { env,db,userId:'verified',isPlatformAdmin:false,scopes:['organization:read'],organizationId:ORG,organizationSlug:membership.organizationSlug!,role:'owner',membership }
  const call = (toolName:string,args:Record<string,unknown>={}) => handlePaymentsTools({organization,toolName,args}) as Promise<Record<string,unknown>>
  const tables = ['payments','payment_checkout_holds','payment_authorizations','payment_refunds','usage_events','stripe_connected_accounts']
  const before = await Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results))
  const listed = await call('list_payments',{from:'2000-01-01T00:00:00.000Z',to:'2099-01-01T00:00:00.000Z'})
  assert.equal(listed.organization_id,ORG)
  assert.deepEqual((listed.payments as Array<Record<string,unknown>>).map(payment=>({id:payment.id,title:payment.title,currency:payment.currency,captured_amount:payment.captured_amount,refunded_amount:payment.refunded_amount,to:payment.to})),[{id:'report',title:'Original consultation',currency:'USD',captured_amount:10000,refunded_amount:1000,to:'https://proof.example/dashboard/payments/bookings/payment/report'}])
  const detail = await call('get_payment',{payment_id:'report'})
  assert.deepEqual(detail.purchase,{title:'Original consultation',quantity:1,product_id:null,variant_id:null,session_id:null,price:{unit_amount:10000,currency:'USD',type:'one_time',tax_behavior:'exclusive'}})
  assert.deepEqual(detail.refunds,[{id:'report-refund',amount:1000,status:'succeeded'}])
  assert.equal(detail.dashboard_url,'https://proof.example/dashboard/payments/bookings/payment/report')
  assert.equal(await handlePaymentsTools({organization,toolName:'get_payments_usage',args:{}}), NOT_HANDLED)
  const originalFetch = globalThis.fetch
  const payoutReads:string[]=[]
  let upcomingScenario = false
  const fetchMock = t.mock.method(globalThis,'fetch',async (request,init) => {
   const url = new URL(request instanceof Request?request.url:String(request))
   if(url.origin!=='https://api.stripe.com')return originalFetch(request,init)
   assert.equal(init?.method,'GET')
   assert.equal(new Headers(init?.headers).get('stripe-account'),'acct_seller')
   if(url.pathname==='/v1/balance')return Response.json({object:'balance',livemode:false,available:[{currency:'usd',amount:9000,source_types:{card:9000}}],pending:[],connect_reserved:[{currency:'usd',amount:500}],metadata:{private_bank_account:'private-bank-value'}})
   assert.equal(url.pathname,'/v1/payouts')
   if (upcomingScenario) {
    assert.equal(url.searchParams.has('status'), false)
    return Response.json({ object: 'list', has_more: false, data: ['pending', 'in_transit', 'paid'].map((status, index) => ({ id: `po_status_${status}`, object: 'payout', livemode: false, amount: (index + 1) * 100, currency: 'usd', status, arrival_date: 1900000000, created: 1899990000 })) })
   }
   if(url.searchParams.get('status')==='paid'){
    assert.equal(url.searchParams.get('arrival_date[gte]'),'1893456000')
    assert.equal(url.searchParams.get('arrival_date[lt]'),'1924992000')
    const next=url.searchParams.has('starting_after')
    return Response.json({object:'list',has_more:!next,data:[{id:next?'po_export_last':'po_export_first',object:'payout',livemode:false,amount:next?12345:9000,currency:next?'jpy':'usd',status:'paid',arrival_date:1900000000,created:1899990000}]})
   }
   payoutReads.push(url.searchParams.get('starting_after')??'first')
   const next = url.searchParams.has('starting_after')
   return Response.json({object:'list',has_more:!next,data:next?[]:[{id:'po_report',object:'payout',livemode:false,amount:9000,currency:'usd',status:'paid',arrival_date:1900000000,created:1899990000,automatic:true,destination:'private-bank-value',metadata:{note:'private-payout-note'}}]})
  })
  let payouts:Record<string,unknown>
  try {
   payouts = await call('get_payment_payouts')
   assert.deepEqual(payouts.balance,{available:[{currency:'USD',amount:9000}],pending:[]})
   assert.equal(payouts.next_cursor,'po_report')
   assert.deepEqual((payouts.payouts as Array<Record<string,unknown>>).map(payout=>({id:payout.id,amount:payout.amount,currency:payout.currency,dashboard_url:payout.dashboard_url})),[{id:'po_report',amount:9000,currency:'USD',dashboard_url:'https://proof.example/dashboard/payments/payments/payout-method'}])
   assert.deepEqual((await call('get_payment_payouts',{after:'po_report'})).payouts,[])
   assert.deepEqual(payoutReads,['first','po_report'])
   const principal={organizationId:ORG,userId:'verified',role:'owner'}
   const accounts=(await db.prepare(servicedStripeAccountsQuery(ORG).query).bind(ORG,ORG).all<ServicedStripeAccount>()).results
   // Midnight on 1 October in UTC is the evening of 30 September in the business's New York clock, so the payment is September's.
   const performance=preparePaymentPerformance(ORG,2026,'2026-09',true,true)
   const report=performance.read(await executeBatch(db,performance.queries),ORG)
   assert.deepEqual(report.months.find(month=>month.month==='2026-10')!.paid,0)
   assert.deepEqual(report.months.find(month=>month.month==='2026-09'),{month:'2026-09',paid:10000,refunded:1000,fees:0,channels:0,upcoming:0,total:9000,channel_reservations:[]})
   assert.equal(report.comparison!.year,2025)
   assert.deepEqual(report.comparison!.months,Array.from({length:12},(_,index)=>({month:`2025-${String(index+1).padStart(2,'0')}`,paid:0,refunded:0,fees:0,channels:0,upcoming:0,total:0,channel_reservations:[]})))
   const exported=await paymentPayoutExport(env,principal,accounts,payoutFilters({status:'paid',arrival_from:'2030-01-01',arrival_to:'2030-12-31'}))
   const csv=await new Response(exported).text()
   assert.equal(csv.trim().split('\r\n').length,3)
   assert.match(csv,/"90.00","USD","paid","po_export_first"/)
   assert.match(csv,/"12345","JPY","paid","po_export_last"/)
   upcomingScenario = true
   const upcomingFilter = payoutFilters({ status: 'upcoming' })
   const upcoming = await paymentPayouts(env, principal, accounts, undefined, upcomingFilter)
   assert.deepEqual(upcoming.payouts.map(row => [row.id, row.status]), [['po_status_pending', 'pending'], ['po_status_in_transit', 'in_transit']])
   const upcomingCsv = await paymentPayoutExport(env, principal, accounts, upcomingFilter)
   assert.equal(upcomingCsv.trim().split('\r\n').length, 3)
   assert.match(upcomingCsv, /"1.00","USD","pending","po_status_pending"/)
   assert.match(upcomingCsv, /"2.00","USD","in_transit","po_status_in_transit"/)
   assert.doesNotMatch(upcomingCsv, /po_status_paid/)


  } finally { fetchMock.mock.restore() }
  for(const value of [listed,detail,payouts])assert.doesNotMatch(JSON.stringify(value),/private-|acct_seller|buyer_user_id|stripe_account_id|price_snapshot_json|idempotency_key|created_by|source_types|connect_reserved/u)
  assert.deepEqual(await Promise.all(tables.map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results)),before)
 } finally { await runtime.dispose() }
})
test('Stripe fee reports bill the posted payout debit once to its connected workspace and retain signed cost revisions', { timeout: 120000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await payable(db, 'cost')
  await db.prepare("UPDATE payments SET stripe_charge_id='ch_cost' WHERE id='cost'").run()
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG,NOW,NOW).run()
  const calls: number[] = []
  const fetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(input instanceof Request ? input.url : String(input))
   if (url.hostname !== 'api.stripe.com') return fetch(input, init)
   if (url.pathname.startsWith('/v1/payouts/')) {
    assert.equal(new Headers(init?.headers).get('stripe-account'), 'acct_seller')
    return Response.json({ object: 'payout', id: url.pathname.split('/').at(-1), livemode: false })
   }
   if (url.pathname === '/v1/balance_transactions/txn_payout_fee') {
    assert.equal(new Headers(init?.headers).get('stripe-account'), null)
    return Response.json({ object: 'balance_transaction', id: 'txn_payout_fee', net: -522, currency: 'usd', created: 1790812800, reporting_category: 'fee' })
   }
   assert.equal(url.pathname, '/v1/billing/meter_events')
   const form = new URLSearchParams(String(init?.body))
   assert.equal(form.get('event_name'), 'krabiclaw_stripe_cost')
   assert.equal(form.get('payload[stripe_customer_id]'), 'cus_operating')
   assert.equal(form.get('identifier'), new Headers(init?.headers).get('idempotency-key'))
   calls.push(Number(form.get('payload[value]')))
   return Response.json({ object: 'billing.meter_event', timestamp: 1 })
  })
  const stripe = new Stripe(env.STRIPE_SECRET_KEY!, { httpClient: Stripe.createFetchHttpClient() })
  const csv = (amount: string) => `fee_transaction_id,balance_transaction_id,incurred_by,currency,amount,tax,incurred_at
fee1,txn_card,ch_cost,usd,${amount},0.20,2026-10-01T00:00:00Z
fee2,txn_payout_fee,po_first,usd,2.601,0,2026-10-01T00:00:00Z
fee2,txn_payout_fee,po_second,usd,2.611,0,2026-10-01T00:00:00Z
fee3,txn_other,unknown,usd,5.00,0,2026-10-01T00:00:00Z
`
  await ingestStripeFeeReport(db, false, csv('3.00'), stripe, env)
  await ingestStripeFeeReport(db, false, csv('3.00'), stripe, env)
  await ingestStripeFeeReport(db, false, csv('2.00'), stripe, env)
  assert.deepEqual(calls, [522, 320, -100])
  assert.deepEqual(await db.prepare("SELECT organization_id,SUM(amount) AS amount FROM payment_cost_snapshots WHERE incurred_by='txn_payout_fee' GROUP BY organization_id").first(), { organization_id: ORG, amount: 522 })
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM payment_cost_snapshots WHERE organization_id IS NULL').first('n'), 1)
  assert.equal(stripeFeeMinor(stripeFeeScaled('-0.003000000000000000') + stripeFeeScaled('-0.001160000000000000'), 'USD'), 0)
  assert.equal(stripeFeeMinor(stripeFeeScaled('0.005'), 'USD'), 1)
  assert.equal(stripeFeeMinor(stripeFeeScaled('1.5'), 'JPY'), 2)
  assert.throws(() => stripeFeeScaled('1,20'), /exact decimal/u)
 } finally { await runtime.dispose() }
})

test('Checkout proof attaches ownership without exposing merchant financial data or transferring an authenticated purchase', {timeout:120000},async t=>{
 const {db,runtime, env: bootEnv}=await boot();try{
  const env={...bootEnv,STRIPE_SECRET_KEY:'sk_test_local_d1_no_stripe_requests'}
  await payable(db,'claim')
  const originalFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(request:RequestInfo|URL,init?:RequestInit)=>{
   const url=new URL(request instanceof Request?request.url:String(request))
   if(url.origin!=='https://api.stripe.com')return originalFetch(request,init)
   assert.equal(new Headers(init?.headers).get('stripe-account'),'acct_seller')
   if(url.pathname==='/v1/charges/ch:claim'||url.pathname==='/v1/charges/ch%3Aclaim')return Response.json({id:'ch:claim',object:'charge',amount:10000,amount_captured:10000,amount_refunded:1000,currency:'usd'})
   if(url.pathname==='/v1/refunds')return Response.json({object:'list',data:[{id:'re:claim',object:'refund',amount:1000,currency:'usd',status:'pending',payment_intent:'pi:claim'}],has_more:false,url:'/v1/refunds'})
   throw new Error(`Unexpected Stripe request ${url.pathname}`)
  })
  await db.prepare("UPDATE payments SET captured_amount=10000,stripe_payment_intent_id='pi:claim',stripe_charge_id='ch:claim',receipt_url='https://example.com/receipt' WHERE id='claim'").run()
  await db.prepare("INSERT INTO payment_refunds(id,payment_id,idempotency_key,stripe_refund_id,amount,reason,status,error,created_by,created_at,updated_at) VALUES('refund:claim','claim','refund-retry:claim','re:claim',1000,'requested_by_customer','pending','operator-only diagnostic','other',?,?)").bind(NOW,NOW).run()
  const token=crypto.randomUUID()+crypto.randomUUID(),hash=await tokenHash(token)
  await db.prepare("UPDATE payments SET return_token_hash=?,return_expires_at='2099-01-01T00:00:00.000Z' WHERE id='claim'").bind(hash).run()
  // Another business's site cannot complete this business's payment.
  await assert.rejects(()=>completePaymentReturn(db,env,'another-org','claim',token,async()=>'verified'),error=>error instanceof HTTPError&&error.statusCode===404)
  // An anonymous checkout's purchase passes to the account that proves it.
  await db.prepare("INSERT INTO user(id,name,email,isAnonymous) VALUES('anon-buyer','Guest','anon-buyer@customers.blawby.test',1)").run()
  await db.prepare("UPDATE payments SET buyer_user_id='anon-buyer' WHERE id='claim'").run()
  assert.deepEqual(await claimCheckoutReturn(db,'verified',token),{payment_id:'claim',claimed:true})
  const originalClaim=await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first()
  const originalPayment=await db.prepare("SELECT * FROM payments WHERE id='claim'").first()
  const originalHold=await db.prepare("SELECT * FROM payment_checkout_holds WHERE payment_id='claim'").first()
  assert.equal(originalClaim?.claimed_user_id,'verified')
  assert.equal(typeof originalClaim?.claimed_at,'string')
  assert.equal(originalPayment?.buyer_user_id,'verified')
  assert.equal(originalHold?.buyer_user_id,'verified')
  assert.deepEqual(await claimCheckoutReturn(db,'verified',token),{payment_id:'claim',claimed:true})
  assert.deepEqual(await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first(),originalClaim)
  assert.deepEqual(await db.prepare("SELECT * FROM payments WHERE id='claim'").first(),originalPayment)
  assert.deepEqual(await db.prepare("SELECT * FROM payment_checkout_holds WHERE payment_id='claim'").first(),originalHold)
  assert.deepEqual((await buyerActivities(db,'verified')).activities.map(({kind,id})=>({kind,id})),[{kind:'payment',id:'claim'}])
  assert.equal(await buyerPaymentActivityPath(db,'verified','claim'),'/dashboard/account/activity/payment/claim')
  assert.deepEqual(await paymentTransactionDestination(db, ORG, 'payments', 'claim'), { to: '/dashboard/payments/bookings/payment/claim' })
  const owned=await loadBuyerBookingDetails(db, env,{userId:'verified',verifiedEmail:null},'payment','claim')
  assert.equal(owned.type,'payment')
  assert.equal(owned.name,'Consultation')
  assert.equal(owned.conversation_id,null)
  // The receipt is the stored row: Stripe's refund events move refunded_amount, not this read.
  assert.deepEqual(owned.payments,[{payer_name:'verified',payment:{id:'claim',currency:'USD',amount:10000,captured_amount:10000,refunded_amount:0,surcharge_amount:0,receipt_url:'https://example.com/receipt'},refunds:[{id:'refund:claim',amount:1000,status:'pending',note:null,created_at:'2026-10-01T00:00:00.000Z'}]}])
  for(const field of ['stripe_account_id','stripe_payment_intent_id','stripe_charge_id','livemode','buyer_user_id','price_snapshot_json'])assert.equal(Object.hasOwn(owned.payments![0]!.payment,field),false)
  for(const field of ['idempotency_key','stripe_refund_id','reason','error','attempted_at','created_by'])assert.equal(Object.hasOwn(owned.payments![0]!.refunds[0]!,field),false)
  assert.deepEqual(await db.prepare("SELECT stripe_account_id,stripe_payment_intent_id,stripe_charge_id,buyer_user_id FROM payments WHERE id='claim'").first(),{stripe_account_id:'acct_seller',stripe_payment_intent_id:'pi:claim',stripe_charge_id:'ch:claim',buyer_user_id:'verified'})
  assert.deepEqual(await db.prepare("SELECT idempotency_key,stripe_refund_id,error,created_by FROM payment_refunds WHERE id='refund:claim'").first(),{idempotency_key:'refund-retry:claim',stripe_refund_id:'re:claim',error:'operator-only diagnostic',created_by:'other'})
  assert.equal(await db.prepare("SELECT buyer_user_id FROM payment_checkout_holds WHERE payment_id='claim'").first('buyer_user_id'),'verified')
  await assert.rejects(()=>claimCheckoutReturn(db,'other',token),error=>error instanceof HTTPError&&error.statusCode===404&&error.statusMessage==='Purchase return proof expired or already used')

  assert.deepEqual((await buyerActivities(db,'verified')).activities.map(activity=>activity.id),['claim'])
  assert.deepEqual(await buyerActivities(db,'other'),{activities:[]})
  await assert.rejects(()=>loadBuyerBookingDetails(db, env,{userId:'other',verifiedEmail:null},'payment','claim'),error=>error instanceof HTTPError&&error.statusCode===404)

  await db.prepare("UPDATE payments SET return_expires_at='2000-01-01T00:00:00.000Z' WHERE return_token_hash=?").bind(hash).run()
  const expiredClaim=await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first()
  assert.equal(expiredClaim?.expires_at,'2000-01-01T00:00:00.000Z')
  await assert.rejects(()=>claimCheckoutReturn(db,'verified',token),error=>error instanceof HTTPError&&error.statusCode===404&&error.statusMessage==='Purchase return proof expired or already used')
  assert.deepEqual(await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first(),expiredClaim)
  assert.equal(await db.prepare("SELECT claimed_user_id FROM payments WHERE id='claim'").first('claimed_user_id'),'verified')

  await db.prepare("UPDATE payments SET return_expires_at='2099-01-01T00:00:00.000Z',buyer_user_id='other' WHERE id='claim'").run()
  const changedOwner=await db.prepare("SELECT * FROM payments WHERE id='claim'").first()
  const currentClaim=await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first()
  assert.equal(changedOwner?.buyer_user_id,'other')
  assert.equal(currentClaim?.claimed_user_id,'verified')
  await assert.rejects(()=>claimCheckoutReturn(db,'verified',token),error=>error instanceof HTTPError&&error.statusCode===404&&error.statusMessage==='Purchase return proof expired or already used')
  assert.deepEqual(await claimCheckoutReturn(db,'other',token),{payment_id:'claim',claimed:true})
  assert.deepEqual(await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first(),currentClaim)
  assert.deepEqual(await db.prepare("SELECT * FROM payments WHERE id='claim'").first(),changedOwner)
  assert.deepEqual(await db.prepare("SELECT * FROM payment_checkout_holds WHERE payment_id='claim'").first(),originalHold)

  await db.prepare('UPDATE payments SET claimed_user_id=NULL WHERE return_token_hash=?').bind(hash).run()
  const retainedClaim=await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first()
  assert.equal(retainedClaim?.claimed_user_id,null)
  assert.equal(retainedClaim?.claimed_at,currentClaim?.claimed_at)
  assert.deepEqual(await claimCheckoutReturn(db,'other',token),{payment_id:'claim',claimed:true})
  await assert.rejects(()=>claimCheckoutReturn(db,'verified',token),error=>error instanceof HTTPError&&error.statusCode===404&&error.statusMessage==='Purchase return proof expired or already used')
  assert.deepEqual(await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first(),retainedClaim)
  assert.deepEqual(await db.prepare("SELECT * FROM payments WHERE id='claim'").first(),{...changedOwner,claimed_user_id:null})
  assert.deepEqual(await db.prepare("SELECT * FROM payment_checkout_holds WHERE payment_id='claim'").first(),originalHold)

  await db.prepare("UPDATE payments SET buyer_user_id=NULL WHERE id='claim'").run()
  const unownedPayment=await db.prepare("SELECT * FROM payments WHERE id='claim'").first()
  assert.equal(unownedPayment?.buyer_user_id,null)
  for(const userId of ['verified','other'])await assert.rejects(()=>claimCheckoutReturn(db,userId,token),error=>error instanceof HTTPError&&error.statusCode===404&&error.statusMessage==='Purchase return proof expired or already used')
  assert.deepEqual(await db.prepare('SELECT return_token_hash,return_expires_at AS expires_at,claimed_at,claimed_user_id FROM payments WHERE return_token_hash=?').bind(hash).first(),retainedClaim)
  assert.deepEqual(await db.prepare("SELECT * FROM payments WHERE id='claim'").first(),unownedPayment)
  assert.deepEqual(await db.prepare("SELECT * FROM payment_checkout_holds WHERE payment_id='claim'").first(),originalHold)
 }finally{await runtime.dispose()}
})

test('buyer Activity groups exact owned visits and immutable orders without manufacturing conversations', {timeout:120000},async()=>{
 const {db,runtime,env}=await boot();try{
  const opening={id:'booking-request',kind:'booking' as const,organization_id:ORG,location_id:null,user_id:'verified',booking_id:null,payload:threadPayloadForGuest({name:'Verified',email:'verified@example.com',ipHash:'private-ip-hash'}),created_at:NOW }
  await db.batch(requestInsertQueries(opening).map(write=>db.prepare(write.query).bind(...write.params)))
  const booking = await claimSessionCapacity(db, { websiteSource: null, policyJson: OPEN_TERMS_JSON, env,organizationId:ORG,productId:'product',sessionId:'session',productVariantId:'variant',partySize:1,userId:'verified' })
  await nameConversationBooking(db, opening.id, booking.bookingId)
  assert.notEqual(booking.bookingId,opening.id)
  const buyerRoute = preparePostLoginRoute('verified')
  assert.deepEqual(buyerRoute.read(null, await executeBatch(db, buyerRoute.queries)), { kind: 'enter', destination: '/dashboard/account' })
  await payable(db,'visit-payment')
  await db.prepare("UPDATE payments SET buyer_user_id='verified',subject_id=?,captured_amount=10000 WHERE id='visit-payment'").bind(booking.bookingId).run()
  await db.prepare("UPDATE payment_checkout_holds SET buyer_user_id='verified',conversation_id=?,status='converted' WHERE payment_id='visit-payment'").bind(opening.id).run()
  const recipientRoute = preparePostLoginRoute('other')
  assert.deepEqual(recipientRoute.read(null, await executeBatch(db, recipientRoute.queries)), { kind: 'onboard', destination: '/dashboard/onboarding' })
  await db.prepare("INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,currency,amount,captured_amount,price_snapshot_json,created_at,updated_at) VALUES('other-payment',?,'other','acct_seller',0,'booking',?,'USD',10000,10000,?,?,?)").bind(ORG,booking.bookingId,JSON.stringify({title:'Other private purchase'}),NOW,NOW).run()
  const visits=(await buyerActivities(db,'verified')).activities
  assert.deepEqual(visits.map(({kind,id,conversation_id,booking_id})=>({kind,id,conversation_id,booking_id})),[{kind:'booking',id:opening.id,conversation_id:opening.id,booking_id:booking.bookingId}])
  assert.equal(await buyerPaymentActivityPath(db,'verified','visit-payment'),`/dashboard/account/activity/booking/${opening.id}`)
  assert.deepEqual(await paymentTransactionDestination(db, ORG, 'payments', 'visit-payment'), { to: `/dashboard/payments/bookings/${booking.bookingId}` })
  await assert.rejects(() => paymentTransactionDestination(db, 'platform', 'platform', 'visit-payment'), { statusCode: 404 })
  // The team's private note on the booking, and its reference and note on a deposit, are never the buyer's to read.
  await recordDepositEntry(db, env, { organizationId: ORG, actorId: 'other' }, booking.bookingId, { kind: 'received', amount_minor: 5000, method: 'cash', paid_on: '2026-10-01', reference: 'Team-only reference', note: 'Team-only note', idempotency_key: 'visit-deposit' })
  await db.prepare("UPDATE bookings SET private_notes='Team-only note' WHERE id=?").bind(booking.bookingId).run()
  const detail=await loadBuyerBookingDetails(db, env,{userId:'verified',verifiedEmail:null},'booking',opening.id)
  assert.deepEqual(detail.payments!.map(item=>item.payment.id),['visit-payment'])
  assert.equal(detail.conversation_id,opening.id)
  assert.equal(detail.private_notes,null)
  assert.doesNotMatch(JSON.stringify(detail),/Team-only/u)
  assert.deepEqual(detail.deposit!.entries.map(entry=>[entry.amount_minor,entry.reference,entry.note]),[[5000,null,null]])
  assert.equal(detail.assigned_member_name,null)
  // The buyer's own trip offers a confirmed visit's itinerary to print; no host record does.
  await db.prepare("UPDATE bookings SET status='confirmed' WHERE id=?").bind(booking.bookingId).run()
  const tripEvent=new H3Event(Object.assign(new Request('https://account.proof.example/api/account/screen'),{runtime:{cloudflare:{env}}}))
  const trip=prepareAccountBookingScreen(tripEvent,'verified',opening.id)
  const tripScreen=await trip.read({id:'verified',email:'verified@example.com',emailVerified:true},await executeBatch(db,trip.queries))
  assert.equal(tripScreen.rows.find(row=>row.id==='itinerary')?.action?.kind,'print_itinerary')
  await db.prepare("UPDATE payments SET refunded_amount=1000 WHERE id='visit-payment'").run()
  const refundedTrip=prepareAccountBookingScreen(tripEvent,'verified',opening.id)
  const {itinerary}=await refundedTrip.read({id:'verified',email:'verified@example.com',emailVerified:true},await executeBatch(db,refundedTrip.queries))
  const captured=detail.payments![0]!.payment.captured_amount
  assert.deepEqual([itinerary?.paid,itinerary?.refunded,itinerary?.net].map(lines=>lines?.map(line=>line.amount)),[[captured],[1000],[captured-1000]])
  await db.prepare("UPDATE payments SET refunded_amount=0 WHERE id='visit-payment'").run()
  await assert.rejects(()=>loadBuyerBookingDetails(db, env,{userId:'verified',verifiedEmail:null},'booking',booking.bookingId),error=>error instanceof HTTPError&&error.statusCode===404)
  await assert.rejects(()=>loadBuyerBookingDetails(db, env,{userId:'other',verifiedEmail:null},'booking',opening.id),error=>error instanceof HTTPError&&error.statusCode===404)
  await db.batch([
    db.prepare("UPDATE bookings SET user_id='other' WHERE id=?").bind(booking.bookingId),
    ...transferBookingGuestSeat({ query: 'c.id = ?', params: [opening.id] }, 'other', NOW).map(write => db.prepare(write.query).bind(...(write.params ?? []))),
    db.prepare("UPDATE conversations SET user_id='other' WHERE id=?").bind(opening.id),
  ])
  assert.equal(await readGuestConversation(db, 'verified', opening.id), null)
  assert.equal((await readGuestConversation(db, 'other', opening.id))?.id, opening.id)
  assert.equal((await buyerActivities(db,'verified')).activities.some(item=>item.kind==='booking'),false)
  await assert.rejects(()=>loadBuyerBookingDetails(db, env,{userId:'verified',verifiedEmail:null},'booking',opening.id),error=>error instanceof HTTPError&&error.statusCode===404)
  const retainedPayment=await loadBuyerBookingDetails(db, env,{userId:'verified',verifiedEmail:null},'payment','visit-payment')
  assert.equal(retainedPayment.conversation_id,null)
  assert.equal(retainedPayment.payments![0]!.payment.id,'visit-payment')
  assert.equal(await db.prepare("SELECT buyer_user_id FROM payments WHERE id='visit-payment'").first('buyer_user_id'),'verified')
  assert.deepEqual(buyerRoute.read(null, await executeBatch(db, buyerRoute.queries)), { kind: 'enter', destination: '/dashboard/account' })
  assert.deepEqual(recipientRoute.read(null, await executeBatch(db, recipientRoute.queries)), { kind: 'enter', destination: '/dashboard/account' })
  await assert.rejects(conversationPageFor(db,env,'verified',opening.id), {statusCode:404})
  assert.deepEqual(await listConversations(db,null,{userId:'verified',buyerAudience:true}),[])
 }finally{await runtime.dispose()}
})

test('buyer conversations hide merchant facts and preserve public unread receipts and immutable reply retries', {timeout:120000},async()=>{
 const {db,runtime, env: bootEnv}=await boot();try{
  const env={...bootEnv,BETTER_AUTH_SECRET:'local-proof-secret-long-enough-for-auth',BETTER_AUTH_URL:'https://proof.example',STRIPE_SECRET_KEY:'sk_test_local_d1_no_stripe_requests',NUXT_PUBLIC_PLATFORM_DOMAIN:'https://proof.example',EMAIL_REPLY_SECRET:'local-reply-proof',EMAIL_DELIVERY_MODE:'log_only',WHATSAPP_DELIVERY_MODE:'log_only'}
  // The member who answers is the business's owner, so the guest's messages alert them.
  await db.prepare("INSERT INTO member(id,organizationId,userId,role,createdAt) VALUES('other-member',?,'other','owner',1)").bind(ORG).run()
  await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('other', 'messages', 1, 0, 1)").run()
  const opening=requestInsertQueries({id:'buyer-conversation',kind:'contact',organization_id:ORG,location_id:null,user_id:'verified',booking_id:null,payload:{guest:{name:'Verified',email:'verified@example.com',phone:null},subject:'Sandbox conversation',consent_at:null,ip_hash:'private-ip-hash',answers:[]},created_at:NOW },undefined,{words:'My question'})
  await db.batch(opening.map(write=>db.prepare(write.query).bind(...write.params)))
  const question=(await db.prepare("SELECT id FROM messages WHERE conversation_id='buyer-conversation' AND event_name='thread.submission'").first<string>('id'))!
  const publicReply=await appendMessage(db,{conversationId:'buyer-conversation',authorKind:'member',authorUserId:'other',channel:'web',eventName:'thread.member_reply',body:'Public host reply',payload:{provider_secret:'private-diagnostic'},dedupeKey:'public-host-reply'})
  const capture=await appendMessage(db,{conversationId:'buyer-conversation',authorKind:PLATFORM_MESSAGE_AUTHOR_KIND,authorUserId:null,eventName:'payment.payment_captured',body:'Payment received',payload:{stripe_charge_id:'private-charge',amount:10000,currency:'USD'},dedupeKey:'public-capture'})
  // A member's words that are not a reply to the guest, and a dispute: the business's alone.
  await appendMessage(db,{conversationId:'buyer-conversation',authorKind:'member',authorUserId:'other',body:'Internal staff note',dedupeKey:'internal-note'})
  await appendMessage(db,{conversationId:'buyer-conversation',authorKind:PLATFORM_MESSAGE_AUTHOR_KIND,authorUserId:null,eventName:'payment.dispute_created',body:'Merchant dispute diagnostic',payload:{stripe_dispute_id:'private-dispute'},dedupeKey:'merchant-dispute'})
  // A member archived it for themselves; the guest's own view does not change.
  await archiveConversation(db,{organizationId:ORG,conversationId:'buyer-conversation',userId:'other',archived:true})
  const secrets=['private-ip-hash','private-diagnostic','private-charge','private-dispute','Internal staff note','Merchant dispute diagnostic']
  const thread=await conversationPageFor(db,env,'verified','buyer-conversation')
  assert.deepEqual(thread.entries.filter(entry=>entry.type!=='day').map(entry=>entry.id),[question,publicReply.id,capture.id])
  assert(thread.entries.every(entry=>entry.type!=='message'||((entry.author_user_id===null||(entry.side==='guest'&&entry.author_user_id==='verified'))&&entry.deliveries.length===0)))
  assert.equal(thread.capabilities.can_manage_participants,false)
  assert.deepEqual(thread.entries.filter(item=>item.type!=='day').map(item=>item.type==='message'?[item.side,item.author,item.body]:item.type==='event'?['event',item.text]:[item.type]),
   [['guest','You','My question'],['business','Payments','Public host reply'],['event','Payment received · $100.00']])
  if(thread.conversation.kind==='team')throw new Error('Expected the buyer’s conversation')
  assert.deepEqual(thread.conversation.composer,{channel:'email'})
  for(const secret of secrets)assert.equal(JSON.stringify(thread).includes(secret),false,secret)
  const inbox=await listConversations(db,null,{userId:'verified',buyerAudience:true})
  // The newest messages are the internal note and the dispute; the buyer's row previews the newest message they can read
  // (Blawby's payment message, from the business), unread.
  assert.deepEqual(inbox.map(row=>[row.id,row.preview,row.preview_from,row.preview_notice,row.title,row.unread]),[['buyer-conversation','Payment received · $100.00','Payments',true,'Payments',true]])
  const thaiInbox=await listConversations(db,null,{userId:'verified',buyerAudience:true,locale:'th'})
  assert.deepEqual(thaiInbox.map(row=>[row.id,row.preview,row.preview_from,row.title,row.unread]),[['buyer-conversation','ได้รับการชำระเงินแล้ว · US$100.00','Payments','Payments',true]])
  assert.deepEqual(await listConversations(db,null,{userId:'other',buyerAudience:true}),[])
  // Opening it reads it through the newest message they were shown; what they cannot see does not keep it unread.
  await markConversationRead(db,{organizationId:ORG,conversationId:'buyer-conversation',userId:'verified',throughMessageId:capture.id})
  const readInbox=await listConversations(db,null,{userId:'verified',buyerAudience:true})
  assert.deepEqual(readInbox.map(row=>[row.id,row.unread]),[['buyer-conversation',false]])
  assert.deepEqual(await listConversations(db,null,{userId:'verified',buyerAudience:true,unreadOnly:true}),[])
  assert.deepEqual((await conversationPageFor(db,env,'verified','buyer-conversation')).entries,thread.entries)
  const input={threadId:'buyer-conversation',userId:'verified',body:'My web reply',photos:[],idempotencyKey:'buyer-reply-key'}
  const send = async ({threadId,userId,...reply}: typeof input) => {
    const {conversation,role} = await resolveConversationAccess(db,userId,threadId)
    if (role !== 'guest') throw new HTTPError({statusCode:404,statusMessage:'Conversation not found'})
    return await sendConversationMessage(env,{...reply,conversation,role,userId,senderName:userId})
  }
  await send(input)
  const ledger=(await db.prepare("SELECT * FROM messages WHERE conversation_id='buyer-conversation' ORDER BY sequence").all()).results
  const message=ledger.find(entry=>entry.body===input.body)
  assert(message)
  assert.equal(message.author_user_id,'verified')
  assert.equal(message.channel,'web')
  const ownReplyView=await conversationPageFor(db,env,'verified','buyer-conversation')
  assert.equal(ownReplyView.entries.find(entry=>entry.type==='message'&&entry.id===message.id)?.author_user_id,'verified')
  assert(ownReplyView.entries.every(entry=>entry.type!=='message'||entry.author_user_id===null||(entry.side==='guest'&&entry.author_user_id==='verified')))
  // The conversation's projection: its inbox order and its reply tasks.
  const projectionOf=async()=>({last_message_at:await db.prepare("SELECT last_message_at FROM conversations WHERE id='buyer-conversation'").first<string>('last_message_at'),
   tasks:(await db.prepare("SELECT dedupe_key,status,version FROM tasks WHERE subject_type='conversation' AND subject_id='buyer-conversation' ORDER BY dedupe_key").all()).results})
  const projection=await projectionOf()
  assert.equal(projection.last_message_at,message.occurred_at)
  // The owner's alert about it is sent once and recorded on the message.
  const notices=(await db.prepare("SELECT * FROM guest_thread_deliveries WHERE message_id=? ORDER BY id").bind(message.id).all()).results
  assert.deepEqual(notices.map(notice=>[notice.channel,notice.purpose,notice.status]),[['email','owner_alert','sent']])
  await send(input)
  assert.deepEqual((await db.prepare("SELECT * FROM messages WHERE conversation_id='buyer-conversation' ORDER BY sequence").all()).results,ledger)
  assert.deepEqual(await projectionOf(),projection)
  assert.deepEqual((await db.prepare("SELECT * FROM guest_thread_deliveries WHERE message_id=? ORDER BY id").bind(message.id).all()).results,notices)
  await assert.rejects(()=>send({...input,body:'Changed message'}),error=>error instanceof HTTPError&&error.statusCode===409)
  await assert.rejects(()=>send({...input,userId:'other'}),error=>error instanceof HTTPError&&error.statusCode===404)
  // The conversation now belongs to another account: the key names the earlier owner's message, so their retry is refused and writes nothing.
  await db.batch([
    ...transferBookingGuestSeat({query:"c.id='buyer-conversation'"},'other',NOW).map(write=>db.prepare(write.query).bind(...(write.params??[]))),
    db.prepare("UPDATE conversations SET user_id='other' WHERE id='buyer-conversation'"),
  ])
  await assert.rejects(()=>send({...input,userId:'other'}),error=>error instanceof HTTPError&&error.statusCode===409)
  assert.deepEqual((await db.prepare("SELECT * FROM messages WHERE conversation_id='buyer-conversation' ORDER BY sequence").all()).results,ledger)
  const previousActorView=await conversationPageFor(db,env,'other','buyer-conversation')
  assert(previousActorView.entries.every(entry=>entry.type!=='message'||entry.author_user_id===null))
  await assert.rejects(()=>send(input),error=>error instanceof HTTPError&&error.statusCode===404)
  await db.prepare('UPDATE messages SET author_user_id=NULL WHERE id=?').bind(message.id).run()
  const retained=(await db.prepare("SELECT * FROM messages WHERE conversation_id='buyer-conversation' ORDER BY sequence").all()).results
  await assert.rejects(()=>send({...input,userId:'other'}),error=>error instanceof HTTPError&&error.statusCode===409)
  const historicalNullView=await conversationPageFor(db,env,'other','buyer-conversation')
  assert(historicalNullView.entries.every(entry=>entry.type!=='message'||entry.author_user_id===null))
  await assert.rejects(()=>send(input),error=>error instanceof HTTPError&&error.statusCode===404)
  assert.deepEqual((await db.prepare("SELECT * FROM messages WHERE conversation_id='buyer-conversation' ORDER BY sequence").all()).results,retained)
  assert.deepEqual(await projectionOf(),projection)
  assert.deepEqual((await db.prepare("SELECT * FROM guest_thread_deliveries WHERE message_id=? ORDER BY id").bind(message.id).all()).results,notices)
 }finally{await runtime.dispose()}
})

test('tenant deletion retains its connected account for servicing before any capture', {timeout:120000},async()=>{
 const {db,runtime}=await boot();try{
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,country,livemode,status,card_payments_status,requirements_json,created_at,updated_at)VALUES('connected',?,'acct_no_payments','US',0,'ready','active','[]',?,?)").bind(ORG,NOW,NOW).run()
  await retainPaymentsForTenantDeletion(db,ORG)
  await retainPaymentsForTenantDeletion(db,ORG)
  await db.prepare('DELETE FROM organization WHERE id=?').bind(ORG).run()
  const retained=await db.prepare('SELECT organization_id,stripe_account_id,livemode FROM payment_servicing_tenants').all()
  assert.deepEqual(retained.results,[{organization_id:ORG,stripe_account_id:'acct_no_payments',livemode:0}])
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM payments').first('n'),0)
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM stripe_connected_accounts').first('n'),0)
  // The account retained for the deleted tenant is refused for another, whose acceptance state stays.
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,country,livemode,status,card_payments_status,requirements_json,created_at,updated_at)VALUES('platform-connected','platform','acct_no_payments','US',0,'ready','active','[]',?,?)").bind(NOW,NOW).run()
  await assert.rejects(()=>retainPaymentsForTenantDeletion(db,'platform'),/conflicting Payments servicing ownership/u)
  assert.equal(await db.prepare("SELECT stripe_account_id FROM stripe_connected_accounts WHERE organization_id='platform'").first('stripe_account_id'),'acct_no_payments')
 }finally{await runtime.dispose()}
})

test('a rejected Stripe meter submission leaves no metered usage and a source replay uses the same idempotency key', { timeout: 120000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  const event = { organizationId: ORG, kind: 'ad_spend', currency: 'USD', amount: 50000, sourceId: 'google_ads:1234567890:2026-09-30', occurredAt: NOW } as const
  const keys: Array<string | null> = []
  let unavailable = true
  const fetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(input instanceof Request ? input.url : String(input))
   if (url.hostname !== 'api.stripe.com') return fetch(input, init)
   assert.equal(url.pathname, '/v1/billing/meter_events')
   const form = new URLSearchParams(String(init?.body))
   assert.equal(form.get('payload[stripe_customer_id]'), 'cus_operating')
   assert.equal(form.get('payload[value]'), '50000')
   keys.push(new Headers(init?.headers).get('idempotency-key'))
   if (unavailable) return Response.json({ error: { type: 'api_error', message: 'Meter events are unavailable at the test boundary' } }, { status: 500, headers: { 'stripe-should-retry': 'false' } })
   return Response.json({ object: 'billing.meter_event', timestamp: 1 })
  })
  await assert.rejects(() => recordPaymentUsage(db, env, event), /unavailable at the test boundary/u)
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM usage_events WHERE provider_occurred_at IS NOT NULL').first('n'), 0)
  unavailable = false
  await recordPaymentUsage(db, env, event)
  await recordPaymentUsage(db, env, event)
  const key = `payments:${await tokenHash(event.sourceId)}`
  assert.deepEqual(keys, [key, key])
  assert.deepEqual(await db.prepare('SELECT organization_id,quantity FROM usage_events WHERE idempotency_key=?').bind(event.sourceId).first(), { organization_id: ORG, quantity: 50000 })
 } finally { await runtime.dispose() }
})

test('a stay purchase claim cancels Stripe before releasing only its checkout record, and a replay does not cancel twice', { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { db, runtime, env: bootEnv } = await boot()
  try {
    const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_local_boundary', NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_local_boundary' }
    await db.prepare("INSERT INTO business_locations(id,organization_id,slug,title,timezone) VALUES('cabin-site',?,'cabin-site','Cabin','UTC')").bind(ORG).run()
    await db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','cabin',?,'Cabin','cabin','host','host')").bind(ORG).run()
    await db.prepare("INSERT INTO product_locations(organization_id,product_id,location_id,created_by,updated_by) VALUES(?,'cabin','cabin-site','host','host')").bind(ORG).run()
    await db.prepare("INSERT INTO product_stay_configs(product_id,organization_id,internal_name,location_id,created_by,updated_by) VALUES('cabin',?,'Cabin','cabin-site','host','host')").bind(ORG).run()
    await db.prepare("INSERT INTO product_booking_configs(product_id,organization_id,unit,scheduling_mode,online_payment_required,check_in_time,check_out_time,default_capacity,min_nights,deposit_minor,created_by,updated_by) VALUES('cabin',?,'nights','business',1,'15:00','11:00',4,1,30000,'host','host')").bind(ORG).run()
    // A home's one variant is its nightly offer, which every booking of it names.
    await db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('cabin-night',?,'cabin','Night','host','host')").bind(ORG).run()
    const claims = new Map<string, string>()
    for (const [id, from, to] of [['changing', '2099-10-01', '2099-10-03'], ['other-stay', '2099-10-03', '2099-10-04']]) {
      await payable(db, id!)
      await db.prepare("UPDATE payments SET location_id='cabin-site' WHERE id=?").bind(id).run()
      await db.prepare("UPDATE payment_checkout_holds SET product_id='cabin',variant_id=NULL,price_id=NULL,session_id=NULL,location_id='cabin-site',timezone='UTC',starts_at=?,ends_at=? WHERE payment_id=?").bind(from, to, id).run()
      const claim = crypto.randomUUID() + crypto.randomUUID()
      claims.set(id!, claim)
      await db.prepare("UPDATE payments SET return_token_hash=?,return_expires_at='2099-01-01T00:00:00.000Z' WHERE id=?").bind(await tokenHash(claim), id).run()
    }
    for (const date of ['2099-10-01', '2099-10-02', '2099-10-03']) {
      await db.prepare("INSERT INTO product_nights(organization_id,product_id,date,min_stay_arrival,source,updated_by) VALUES(?,'cabin',?,1,'host','host')").bind(ORG, date).run()
      await db.prepare("INSERT INTO prices(id,organization_id,product_variant_id,stay_date,currency,unit_amount,created_by,updated_by) VALUES(?,?,'cabin-night',?,'USD',10000,'host','host')").bind(`price:${date}`, ORG, date).run()
    }
    const stayPurchase = {
      product_id: 'cabin', location_id: 'cabin-site', timezone: 'UTC', check_in_date: '2099-10-01', check_out_date: '2099-10-03',
      adults: 1, children: 0, infants: 0, total_minor: 20000, currency: 'USD', cancellation_policy: 'flexible',
      nightly: [{ date: '2099-10-01', price_minor: 10000 }, { date: '2099-10-02', price_minor: 10000 }],
      guest: { name: 'Guest', email: 'guest@example.com', phone: null, notes: null },
    }
    await db.prepare("UPDATE payments SET amount=20000,price_snapshot_json=? WHERE id='changing'").bind(JSON.stringify({
      title: 'Cabin', tax_code: null, quantity: 1, automatic_tax: false, method_configuration_id: 'pmc_cabin', price: { unit_amount: 20000, currency: 'USD', tax_behavior: 'exclusive' }, stay: stayPurchase,
    })).run()
    await db.prepare("UPDATE payment_checkout_holds SET amount=20000 WHERE payment_id='changing'").run()
    assert.equal(await db.prepare('SELECT count(*) FROM stay_nights').first('count(*)'), 0)
    let nativeStatus = 'processing'
    let cancellations = 0
    let intentReads = 0
    let intentCustomer: string | null = null
    const sessionCustomers: string[] = []
    const originalFetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
      assert.equal(new Headers(init?.headers).get('stripe-account'), 'acct_seller')
      if (url.pathname === '/v1/customer_sessions') {
        const customer = new URLSearchParams(String(init?.body)).get('customer')!
        sessionCustomers.push(customer)
        return Response.json({ object: 'customer_session', client_secret: `cuss_${customer}`, customer })
      }
      if (init?.method === 'POST') {
        assert.equal(url.pathname, '/v1/payment_intents/pi_changing/cancel')
        assert.equal(new URLSearchParams(String(init.body)).get('cancellation_reason'), 'requested_by_customer')
        assert.equal(new Headers(init.headers).get('idempotency-key'), 'krabiclaw-cancel:changing')
        assert.equal(await db.prepare("SELECT status FROM payment_checkout_holds WHERE payment_id='changing'").first('status'), 'active')
        assert.equal(await db.prepare('SELECT count(*) FROM stay_nights').first('count(*)'), 0)
        cancellations++
        nativeStatus = 'canceled'
      } else {
        assert.equal(url.pathname, '/v1/payment_intents/pi_changing')
        intentReads++
      }
      return Response.json({ id: 'pi_changing', object: 'payment_intent', status: nativeStatus, amount: 20000, currency: 'usd', livemode: false, customer: intentCustomer, payment_method_types: ['card'], metadata: { krabiclaw_payment_id: 'changing' } })
    })
    const app = new H3()
    app.use(event => { event.context.organizationId = event.req.headers.get('x-test-organization') ?? ORG })
    app.get('/api/public/payments/:payment_id', paymentHandoffRoute)
    app.post('/api/public/payments/:payment_id/cancel', paymentCancelRoute)
    const cancel = (claim: string, organizationId = ORG) => app.request(Object.assign(new Request('https://payments.proof.example/api/public/payments/changing/cancel', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-organization': organizationId }, body: JSON.stringify({ claim }),
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal((await cancel(crypto.randomUUID() + crypto.randomUUID())).status, 404)
    assert.equal((await cancel(claims.get('changing')!, 'another-business')).status, 404)
    const processing = await cancel(claims.get('changing')!)
    assert.equal(processing.status, 409)
    assert.equal((await processing.json() as { data: { code: string } }).data.code, 'payment_in_progress')
    assert.equal(cancellations, 0)
    assert.equal(await db.prepare("SELECT status FROM payment_checkout_holds WHERE payment_id='changing'").first('status'), 'active')
    nativeStatus = 'requires_payment_method'
    intentReads = 0
    const openHandoff = await app.request(Object.assign(new Request(`https://payments.proof.example/api/public/payments/changing?claim=${claims.get('changing')!}`), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(openHandoff.status, 200, await openHandoff.clone().text())
    assert.equal(openHandoff.headers.get('cache-control'), 'private, no-store')
    const open = await openHandoff.json()
    assert.equal(intentReads, 0, 'the form opens without waiting on Stripe')
    assert.deepEqual(open, {
      payment_id: 'changing', state: 'open', title: 'Cabin', quantity: 1, unit_amount: 20000, deposit: null,
      stay: { product_id: 'cabin', check_in_date: '2099-10-01', check_out_date: '2099-10-03', nights: 2, nightly: [10000, 10000], adults: 1, children: 0, infants: 0, cancellation_policy: 'flexible', installments: null, later_payments_add_tax: false },
      approved_stay_path: null,
      billing_details: { name: 'Guest', email: 'guest@example.com' },
      kind: 'stay', image_url: null, starts_at: null, ends_at: null, timezone: null, party_size: null, order: null, product_slug: 'cabin', location_slug: 'cabin-site', deposit_minor: 30000, free_cancellation_until: null,
      subtotal: 20000, currency: 'USD', expires_at: '2099-09-30T00:00:00.000Z', stripe_account_id: 'acct_seller', publishable_key: 'pk_test_local_boundary',
      payment_method_configuration: 'pmc_cabin', customer_session_client_secret: null, bank_verification_url: null, surcharge_basis_points: null,
    })
    // The guest's email is later verified by an account with a Customer here, which takes over the payment. Whoever holds the
    // claim gets that account's saved cards only when the intent was opened for its Customer.
    const checkoutBuyer = await db.prepare("SELECT buyer_user_id FROM payments WHERE id='changing'").first<string | null>('buyer_user_id')
    await db.prepare("INSERT INTO stripe_connected_customers(user_id,stripe_account_id,livemode,stripe_customer_id,created_at) SELECT 'verified',stripe_account_id,livemode,'cus_linked',? FROM payments WHERE id='changing'").bind(NOW).run()
    await db.prepare("UPDATE payments SET buyer_user_id='verified' WHERE id='changing'").run()
    for (const [customer, secret] of [[null, null], ['cus_other', null], ['cus_linked', 'cuss_cus_linked']] as const) {
      intentCustomer = customer
      const linked = await app.request(Object.assign(new Request(`https://payments.proof.example/api/public/payments/changing?claim=${claims.get('changing')!}`), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(linked.status, 200, await linked.clone().text())
      assert.deepEqual(await linked.json(), { ...open, customer_session_client_secret: secret })
    }
    assert.deepEqual(sessionCustomers, ['cus_linked'])
    intentCustomer = null
    await db.prepare("UPDATE payments SET buyer_user_id=? WHERE id='changing'").bind(checkoutBuyer).run()
    for (const column of ['checkout_expires_at', 'return_expires_at']) {
      const expiry = await db.prepare(`SELECT ${column} AS expires_at FROM payments WHERE id='changing'`).first<string>('expires_at')
      assert(expiry)
      await db.prepare(`UPDATE payments SET ${column}=? WHERE id='changing'`).bind(NOW).run()
      const lapsedPayment = await requirePayment(db, ORG, 'changing')
      const expired = await cancel(claims.get('changing')!)
      assert.equal(expired.status, 409)
      assert.equal((await expired.json() as { data: { code: string } }).data.code, 'payment_expired')
      const expiredHandoff = await app.request(Object.assign(new Request(`https://payments.proof.example/api/public/payments/changing?claim=${claims.get('changing')!}`), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(expiredHandoff.status, 200, await expiredHandoff.clone().text())
      assert.deepEqual(await expiredHandoff.json(), { ...open, state: 'expired', billing_details: null, ...(column === 'checkout_expires_at' ? { expires_at: NOW } : {}) })
      assert.equal(cancellations, 0)
      assert.deepEqual(await requirePayment(db, ORG, 'changing'), lapsedPayment)
      assert.equal(await db.prepare('SELECT count(*) FROM stay_nights').first('count(*)'), 0)
      assert.deepEqual((await db.prepare('SELECT payment_id,status FROM payment_checkout_holds ORDER BY payment_id').all()).results, [{ payment_id: 'changing', status: 'active' }, { payment_id: 'other-stay', status: 'active' }])
      await db.prepare(`UPDATE payments SET ${column}=? WHERE id='changing'`).bind(expiry).run()
    }
    const canceled = await cancel(claims.get('changing')!)
    assert.equal(canceled.status, 200, await canceled.clone().text())
    assert.deepEqual(await canceled.json(), { status: 'canceled' })
    assert.equal((await requirePayment(db, ORG, 'changing')).captured_amount, 0)
    const failedHandoff = await app.request(Object.assign(new Request(`https://payments.proof.example/api/public/payments/changing?claim=${claims.get('changing')!}`), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(failedHandoff.status, 200, await failedHandoff.clone().text())
    assert.deepEqual(await failedHandoff.json(), { ...open, state: 'failed', billing_details: null })
    const calendar = await readHomeCalendar(db, { organizationId: ORG, actorId: 'host', manage: true }, { productId: 'cabin', from: '2099-10-01', to: '2099-10-04' })
    assert.deepEqual(calendar.nights.map(night => [night.date, night.available]), [
      ['2099-10-01', true], ['2099-10-02', true], ['2099-10-03', true],
    ])
    assert.deepEqual((await db.prepare('SELECT payment_id,status FROM payment_checkout_holds ORDER BY payment_id').all()).results, [{ payment_id: 'changing', status: 'released' }, { payment_id: 'other-stay', status: 'active' }])
    assert.equal(await db.prepare('SELECT count(*) FROM stay_nights').first('count(*)'), 0)
    await db.prepare("UPDATE payments SET return_expires_at=?,checkout_expires_at=? WHERE id='changing'").bind(NOW,NOW).run()
    const replay = await cancel(claims.get('changing')!)
    assert.equal(replay.status, 200)
    assert.deepEqual(await replay.json(), { status: 'canceled' })
    assert.equal(cancellations, 1)
  } finally {
    await runtime.dispose()
  }
})

test('ACH review shows bank details and no surcharge, and payment failure frees the booking it made', { timeout: 120_000 }, async (t) => {
  const { db, runtime, env: bootEnv, events } = await boot()
  try {
    const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_SECRET: 'local-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', STRIPE_SECRET_KEY: 'sk_test_local_boundary' }
    await payable(db, 'ach-payment')
    const opening = { id: 'ach-request', kind: 'booking' as const, organization_id: ORG, location_id: null, user_id: 'guest', booking_id: null, payload: threadPayloadForGuest({ name: 'Guest', email: 'guest@example.com', phone: '+12025550114' }), created_at: NOW }
    await db.batch(requestInsertQueries(opening).map(write => db.prepare(write.query).bind(...write.params)))
    await db.prepare("UPDATE payment_checkout_holds SET conversation_id=? WHERE payment_id='ach-payment'").bind(opening.id).run()
    const originalFetch = globalThis.fetch
    let achIntentStatus = 'requires_confirmation'

    t.mock.method(globalThis, 'fetch', async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
      assert.equal(new Headers(init?.headers).get('stripe-account'), 'acct_seller')
      if (url.pathname === '/v1/payment_intents/pi_ach-payment' && init?.method === 'POST') {
        return Response.json({
          id: 'pi_ach-payment',
          object: 'payment_intent',
          status: 'requires_confirmation',
          amount: 10000,
          currency: 'usd',
          livemode: false,
          metadata: { blawby_payment_id: 'ach-payment' },
          amount_details: {
            surcharge: {
              status: 'unavailable',
            },
          },
          payment_method: 'pm_achproof123',
        })
      }
      if (url.pathname === '/v1/payment_methods/pm_achproof123' && init?.method === 'GET') {
        return Response.json({
          id: 'pm_achproof123',
          object: 'payment_method',
          type: 'us_bank_account',
          billing_details: { address: { country: 'US', postal_code: '94103', line1: null, line2: null, city: null, state: null } },
          us_bank_account: {
            bank_name: 'STRIPE TEST BANK',
            last4: '6789',
            routing_number: '110000000',
            account_holder_type: 'individual',
          },
        })
      }
      if (url.pathname === '/v1/payment_intents/pi_ach-payment' && init?.method === 'GET') {
        return Response.json({
          id: 'pi_ach-payment',
          object: 'payment_intent',
          status: achIntentStatus,
          amount: 10000,
          currency: 'usd',
          livemode: false,
          metadata: { blawby_payment_id: 'ach-payment' },
          payment_method: 'pm_achproof123',
        })
      }
      if (url.pathname === '/v1/payment_intents/pi_ach-payment/cancel' && init?.method === 'POST') {
        assert.equal(new Headers(init?.headers).get('idempotency-key'), 'krabiclaw-failed:ach-payment')
        achIntentStatus = 'canceled'
        return Response.json({ id: 'pi_ach-payment', object: 'payment_intent', status: achIntentStatus, amount: 10000, currency: 'usd', livemode: false,
          cancellation_reason: 'abandoned', metadata: { blawby_payment_id: 'ach-payment' } })
      }
      if (url.pathname === '/v1/payment_intents/pi_ach-payment/confirm' && init?.method === 'POST') {
        // A method that leaves the site comes back to the business's own pay page, never the platform.
        assert.equal(new URLSearchParams(String(init.body)).get('return_url'), `https://payments.proof.example/pay/ach-payment?claim=${claim}`)
        achIntentStatus = 'processing'
        return Response.json({
          id: 'pi_ach-payment',
          object: 'payment_intent',
          status: achIntentStatus,
          amount: 10000,
          currency: 'usd',
          client_secret: 'pi_ach-payment_secret',
          payment_method: { id: 'pm_achproof123', type: 'us_bank_account' },
          livemode: false,
          metadata: { blawby_payment_id: 'ach-payment' },
        })
      }
      throw new Error(`Unexpected Stripe request: ${init?.method} ${url.pathname}`)
    })

    const stripe = getStripe(env)
    const claim = crypto.randomUUID() + crypto.randomUUID()
    const hash = await tokenHash(claim)
    await db.prepare("UPDATE payments SET return_token_hash=?,return_expires_at='2099-01-01T00:00:00.000Z' WHERE id='ach-payment'").bind(hash).run()

    // A confirmation decline leaves the purchase open for another method.
    const declinedIntent = {
      id: 'pi_ach-payment', livemode: false, currency: 'usd',
      metadata: { blawby_payment_id: 'ach-payment' },
      status: 'requires_payment_method', amount: 10000,
      last_payment_error: { type: 'card_error', code: 'card_declined' },
    } as Stripe.PaymentIntent
    const originalHold = await db.prepare("SELECT status, expires_at FROM payment_checkout_holds WHERE payment_id='ach-payment'").first()
    await reconcilePaymentIntent(db, stripe, await requirePayment(db, ORG, 'ach-payment'), declinedIntent, env)
    assert.equal((await requirePayment(db, ORG, 'ach-payment')).captured_amount, 0)
    const handoff = await paymentHandoff(db, { ...env, NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_local_boundary' }, ORG, 'ach-payment', claim)
    assert.equal(handoff.state, 'open')
    assert.deepEqual(handoff.billing_details, { name: 'Guest', email: 'guest@example.com', phone: '+12025550114' })
    assert.deepEqual(await db.prepare("SELECT status, expires_at FROM payment_checkout_holds WHERE payment_id='ach-payment'").first(), originalHold)
    assert.equal(events.take('payment.financial'), undefined)

    const review = await reviewPayment(db, env, ORG, 'ach-payment', claim, 'pm_achproof123', null)
    assert.equal(review.surcharge, 0)
    assert.equal(review.tax, 0)
    assert.equal(review.total, 10000)
    assert.equal(review.method.type, 'us_bank_account')
    assert.equal(review.method.bank_name, 'STRIPE TEST BANK')
    assert.equal(review.method.last4, '6789')

    const confirm = await confirmPayment(db, env, ORG, 'ach-payment', claim, { payment_method_id: 'pm_achproof123', total: 10000 }, 'https://payments.proof.example')
    assert.deepEqual(confirm, { status: 'processing', taken: false, client_secret: null, requires_action: false, bank_verification_url: null })

    const payment = await requirePayment(db, ORG, 'ach-payment')
    assert.ok(payment.subject_id)
    assert.equal(payment.captured_amount, 0)
    assert.equal(await db.prepare('SELECT status FROM bookings WHERE id=?').bind(payment.subject_id).first('status'), 'confirmed')
    assert.deepEqual(await holdOf(db, 'ach-payment'), { status: 'converted', expires_at: '2099-09-30T00:00:00.000Z' })

    // The bank can fail long after the checkout expires. The financial event cancels the booking.
    const failedIntent = {
      id: 'pi_ach-payment', livemode: false, currency: 'usd', metadata: { blawby_payment_id: 'ach-payment' },
      status: 'requires_payment_method', amount: 10000,
      last_payment_error: { code: 'bank_account_unusable', message: 'The bank payment failed' },
    } as unknown as Stripe.PaymentIntent
    await db.prepare("UPDATE payments SET checkout_expires_at='2000-01-01T00:00:00.000Z' WHERE id='ach-payment'").run()
    await reconcilePaymentIntent(db, stripe, await requirePayment(db, ORG, 'ach-payment'), failedIntent, env)
    assert.equal((await requireClaimedPayment(db, env, ORG, 'ach-payment', claim)).state, 'failed')
    await events.runNext(env, 'payment.financial')
    assert.equal(await db.prepare('SELECT status FROM bookings WHERE id=?').bind(payment.subject_id).first('status'), 'cancelled')
    assert.equal(await db.prepare("SELECT count(*) FROM messages WHERE conversation_id=? AND event_name='payment.payment_failed'").bind(opening.id).first('count(*)'), 1)
  } finally {
    await runtime.dispose()
  }
})

test('a business registered for Stripe Tax has tax calculated by Stripe from the billing address, attached to the intent and confirmed as reviewed', { timeout: 120_000 }, async (t) => {
  const { db, runtime, env: bootEnv } = await boot()
  try {
    const env = { ...bootEnv, STRIPE_SECRET_KEY: 'sk_test_local_boundary' }
    await payable(db, 'taxed')
    await db.prepare("UPDATE payments SET price_snapshot_json=? WHERE id='taxed'").bind(JSON.stringify({ title: 'Consultation', tax_code: 'txcd_20030000', price: { unit_amount: 10000, currency: 'USD', tax_behavior: 'exclusive' }, quantity: 1, automatic_tax: true, method_configuration_id: 'pmc_seller' })).run()
    await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,surcharge_basis_points,created_at,updated_at) VALUES('connected',?,'acct_replacement',0,'US','ready',300,?,?)").bind(ORG, NOW, NOW).run()
    // The checkout opened before the business changed accounts: it is paid on the earlier one, with the business's surcharge.
    await db.prepare("INSERT INTO payment_servicing_tenants(organization_id,stripe_account_id,livemode,fee_mode,retained_at) VALUES(?,'acct_seller',0,'separate',?)").bind(ORG, NOW).run()
    const claim = crypto.randomUUID() + crypto.randomUUID()
    await db.prepare("UPDATE payments SET return_token_hash=?,return_expires_at='2099-01-01T00:00:00.000Z' WHERE id='taxed'").bind(await tokenHash(claim)).run()
    const sent: Record<string, URLSearchParams> = {}
    let calculations = 0
    const originalFetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request))
      if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
      assert.equal(new Headers(init?.headers).get('stripe-account'), 'acct_seller')
      const body = new URLSearchParams(String(init?.body ?? ''))
      if (url.pathname === '/v1/payment_methods/pm_cardUS' && init?.method === 'GET') {
        return Response.json({ id: 'pm_cardUS', object: 'payment_method', type: 'card', billing_details: { address: { country: 'US', postal_code: '98104', line1: null, line2: null, city: null, state: null } }, card: { brand: 'visa', last4: '4242', funding: 'credit', wallet: null } })
      }
      if (url.pathname === '/v1/tax/calculations' && init?.method === 'POST') {
        calculations += 1
        sent.calculation = body
        return Response.json({ id: 'taxcalc_taxed', object: 'tax.calculation', amount_total: 11025, tax_amount_exclusive: 1025, tax_amount_inclusive: 0 })
      }
      if (url.pathname === '/v1/payment_intents/pi_taxed' && init?.method === 'POST') {
        sent.update = body
        return Response.json({ id: 'pi_taxed', object: 'payment_intent', status: 'requires_confirmation', amount: Number(body.get('amount')), currency: 'usd', livemode: false, metadata: { blawby_payment_id: 'taxed' }, payment_method: 'pm_cardUS', amount_details: { surcharge: { status: 'available', maximum_amount: 330 } } })
      }
      if (url.pathname === '/v1/payment_intents/pi_taxed' && init?.method === 'GET') {
        return Response.json({ id: 'pi_taxed', object: 'payment_intent', status: 'requires_confirmation', amount: 11025, currency: 'usd', livemode: false, metadata: { blawby_payment_id: 'taxed' }, payment_method: 'pm_cardUS' })
      }
      if (url.pathname === '/v1/payment_intents/pi_taxed/confirm' && init?.method === 'POST') {
        sent.confirm = body
        return Response.json({ id: 'pi_taxed', object: 'payment_intent', status: 'processing', amount: 11355, currency: 'usd', client_secret: 'pi_taxed_secret', payment_method: 'pm_cardUS', livemode: false, metadata: { blawby_payment_id: 'taxed' } })
      }
      throw new Error(`Unexpected Stripe request: ${init?.method} ${url.pathname}`)
    })
    const review = await reviewPayment(db, env, ORG, 'taxed', claim, 'pm_cardUS', '203.0.113.9')
    // Stripe Tax located the buyer by the card's billing address, for the purchase's own amount, tax code and behavior.
    assert.equal(calculations, 1)
    assert.equal(sent.calculation!.get('currency'), 'usd')
    assert.equal(sent.calculation!.get('line_items[0][amount]'), '10000')
    assert.equal(sent.calculation!.get('line_items[0][reference]'), 'taxed')
    assert.equal(sent.calculation!.get('line_items[0][tax_behavior]'), 'exclusive')
    assert.equal(sent.calculation!.get('line_items[0][tax_code]'), 'txcd_20030000')
    assert.equal(sent.calculation!.get('customer_details[address][country]'), 'US')
    assert.equal(sent.calculation!.get('customer_details[address][postal_code]'), '98104')
    assert.equal(sent.calculation!.get('customer_details[address_source]'), 'billing')
    assert.equal(sent.calculation!.get('customer_details[ip_address]'), null)
    // The intent charges Stripe's taxed total and carries the calculation, so Stripe records the tax transaction.
    assert.equal(sent.update!.get('amount'), '11025')
    assert.equal(sent.update!.get('hooks[inputs][tax][calculation]'), 'taxcalc_taxed')
    assert.equal(sent.update!.get('payment_method'), 'pm_cardUS')
    // The surcharge is the business's rate on the taxed amount, inside Stripe's maximum.
    assert.deepEqual({ subtotal: review.subtotal, tax: review.tax, tax_included: review.tax_included, surcharge: review.surcharge, total: review.total }, { subtotal: 10000, tax: 1025, tax_included: 0, surcharge: 330, total: 11355 })
    const stored = JSON.parse(await db.prepare("SELECT review_json FROM payments WHERE id='taxed'").first<string>('review_json') ?? '{}')
    assert.deepEqual({ tax: stored.tax, total: stored.total }, { tax: 1025, total: 11355 })

    // A total other than the one reviewed is not confirmed.
    await assert.rejects(confirmPayment(db, env, ORG, 'taxed', claim, { payment_method_id: 'pm_cardUS', total: 10330 }, 'https://payments.proof.example'), /Review the payment again/u)
    assert.equal(sent.confirm, undefined)
    const confirmed = await confirmPayment(db, env, ORG, 'taxed', claim, { payment_method_id: 'pm_cardUS', total: 11355 }, 'https://payments.proof.example')
    assert.equal(confirmed.status, 'processing')
    assert.equal(sent.confirm!.get('amount_to_confirm'), '11355')
    assert.equal(sent.confirm!.get('amount_details[surcharge][amount]'), '330')
  } finally {
    await runtime.dispose()
  }
})

const CHECKOUT_REPLY_SECRET = 'local-proof-reply'
async function confirmable(db: D1Database, id: string, holdExpires: string, checkoutExpires = '2099-09-30T00:00:00.000Z') {
 await payable(db, id, checkoutExpires)
 const claim = crypto.randomUUID() + crypto.randomUUID()
 // A site checkout's conversation, as createProductBooking writes it. Its booking is attached at settlement.
 const provenance = { source: 'website', external_reference: null, actor_user_id: null, idempotency_key: `checkout-${id}`, fingerprint: `fingerprint-${id}`, guest_acknowledgement: true, creation_kind: 'checkout' as const, creation_status: 'pending' as const, followups_completed: false }
 const threadId = `request-${id}`
 const cancellation = await createReplayableReservationCancelToken(CHECKOUT_REPLY_SECRET, threadId)
 const opening = { id: threadId, kind: 'booking' as const, organization_id: ORG, location_id: null, user_id: 'guest', booking_id: null, payload: { ...threadPayloadForGuest({ name: 'Guest', email: 'buyer@mail-fixture.blawby.com' }), provenance,
  cancellation: { token_hash: await hashReservationCancelToken(cancellation.token), expires_at: cancellation.expiresAt, used_at: null } }, created_at: NOW }
 await db.batch(requestInsertQueries(opening).map(write => db.prepare(write.query).bind(...write.params)))
 await db.prepare("UPDATE payments SET return_token_hash=?,return_expires_at='2099-01-01T00:00:00.000Z',review_json=? WHERE id=?").bind(await tokenHash(claim), JSON.stringify({ payment_method_id: 'pm_proof', subtotal: 10000, tax: 0, tax_included: 0, surcharge: 0, total: 10000, reviewed_at: NOW }), id).run()
 await db.prepare('UPDATE payment_checkout_holds SET expires_at=?,conversation_id=? WHERE payment_id=?').bind(holdExpires, opening.id, id).run()
 return claim
}
/** Stripe's answers for the intents, charges and refunds a confirmation and its settlement read, and the platform meter its captured volume is billed on. */
function fakeStripe(t: TestContext, handle: (url: URL, init: RequestInit | undefined) => Promise<Response | null> | Response | null, statuses: Record<string, string>) {
 const originalFetch = globalThis.fetch
 const calls = { confirm: [] as string[], capture: [] as string[], cancel: [] as string[], refund: [] as string[], read: [] as string[], billed: [] as string[] }
 const cancellations = new Map<string, string | null>()
 t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(request instanceof Request ? request.url : String(request))
  if (url.origin !== 'https://api.stripe.com') return originalFetch(request, init)
  if (url.pathname === '/v1/billing/meter_events') {
   const body = new URLSearchParams(String(init?.body))
   assert.equal(new Headers(init?.headers).get('stripe-account'), null)
   assert.equal(body.get('payload[stripe_customer_id]'), 'cus_operating')
   calls.billed.push(`${body.get('event_name')}:${body.get('payload[value]')}`)
   return Response.json({ object: 'billing.meter_event', event_name: body.get('event_name'), identifier: body.get('identifier'), payload: {}, timestamp: 1, created: 1, livemode: false })
  }
  assert.equal(new Headers(init?.headers).get('stripe-account'), url.pathname.startsWith('/v1/application_fees') ? null : 'acct_seller')
  const handled = await handle(url, init)
  if (handled) return handled
  const [, , resource, id, action] = url.pathname.split('/')
  const paymentId = id?.replace(/^(pi|ch)_/u, '')
  const charge = { id: `ch_${paymentId}`, object: 'charge', livemode: false, amount: 10000, amount_captured: statuses[paymentId!] === 'succeeded' ? 10000 : 0, currency: 'usd', created: 1_790_000_000,
   payment_intent: `pi_${paymentId}`, receipt_url: 'https://pay.stripe.com/receipts/proof', billing_details: { email: 'buyer@mail-fixture.blawby.com' } }
  const intent = () => ({ id: `pi_${paymentId}`, object: 'payment_intent', livemode: false, currency: 'usd', amount: 10000,
   amount_received: statuses[paymentId!] === 'succeeded' ? 10000 : 0, status: statuses[paymentId!], client_secret: `pi_${paymentId}_secret`,
   payment_method: 'pm_proof', latest_charge: ['succeeded', 'requires_capture'].includes(statuses[paymentId!]!) ? { ...charge, amount_captured: statuses[paymentId!] === 'succeeded' ? charge.amount : 0 } : null,
   cancellation_reason: cancellations.get(paymentId!) ?? null, last_payment_error: null, metadata: { [paymentId === 'authenticating' ? 'blawby_payment_id' : 'krabiclaw_payment_id']: paymentId } })
  if (resource === 'payment_intents' && action === 'confirm') { calls.confirm.push(paymentId!); return Response.json(intent()) }
  if (resource === 'payment_intents' && action === 'capture') { calls.capture.push(paymentId!); statuses[paymentId!] = 'succeeded'; return Response.json(intent()) }
  if (resource === 'payment_intents' && action === 'cancel') {
   calls.cancel.push(paymentId!)
   statuses[paymentId!] = 'canceled'
   cancellations.set(paymentId!, new URLSearchParams(String(init?.body)).get('cancellation_reason'))
   return Response.json(intent())
  }
  if (resource === 'payment_intents' && init?.method === 'GET') { calls.read.push(paymentId!); return Response.json(intent()) }
  if (resource === 'charges') return Response.json(charge)
  if (resource === 'refunds' && init?.method === 'POST') { const paid = new URLSearchParams(String(init.body)).get('payment_intent')!; calls.refund.push(paid); return Response.json({ id: `re_${paid}`, object: 'refund', created: Math.floor(Date.now() / 1000), amount: 10000, currency: 'usd', status: 'succeeded', payment_intent: paid, reason: 'requested_by_customer', metadata: { krabiclaw_refund_id: new URLSearchParams(String(init.body)).get('metadata[blawby_refund_id]') } }) }
  throw new Error(`Unexpected Stripe request ${init?.method} ${url.pathname}`)
 })
 return calls
}
for (const mode of ['standard', 'separate'] as const) test(`a rent link for a manually entered stay closes only its own month after Stripe confirms payment (${mode})`, { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = { ...stripeEnv(bootEnv), NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
    NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_proof', STRIPE_PAYMENTS_METHOD_CONFIGURATION: 'pmc_proof' } as CloudflareEnv
  await db.batch([
   db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('rent-plan','business',?,'active',1)").bind(ORG),
   db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,card_payments_status,fee_mode,stripe_refreshed_at,created_at,updated_at) VALUES('rent-account',?,'acct_seller',0,'US','ready','active',?,?,?,?)").bind(ORG, mode, NOW, NOW, NOW),
   db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','rent-home',?,'Garden flat','garden-flat','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('rent-variant',?,'rent-home','Night','host','host')").bind(ORG),
   db.prepare(`INSERT INTO bookings(id,organization_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,currency)
     VALUES('manual-rent',?,'rent-home','rent-variant','2026-01-01','2026-03-01','UTC',1,1,0,0,'confirmed','{}',590000,'USD')`).bind(ORG),
   ...requestInsertQueries({ id: 'rent-conversation', kind: 'booking', organization_id: ORG, location_id: null, user_id: null, booking_id: 'manual-rent',
     payload: threadPayloadForGuest({ name: 'Tenant', email: 'tenant@mail-fixture.blawby.com' }), created_at: NOW }).map(write => db.prepare(write.query).bind(...write.params)),
  ])
  await writeExistingPaymentTasks(db, ORG, { write: true })
  const owes = async () => (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.flatMap(booking => booking.items.map(item => item.owed_minor))
  assert.deepEqual(await owes(), [310000, 280000])

  let metadata: Record<string, string> = {}
  let description: string | null = null
  let status = 'draft'
  let applicationFee = 0
  const created = Date.parse(NOW) / 1000
  const url = 'https://invoice.stripe.com/i/rent-proof'
  const stripeCalls = fakeStripe(t, (request, init) => {
   const body = new URLSearchParams(String(init?.body))
   switch (request.pathname) {
    case '/v1/customers': return Response.json({ id: 'cus_rent' })
    case '/v1/invoices':
     metadata = Object.fromEntries([...body].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]))
     assert.equal(body.get('collection_method'), 'send_invoice')
     description = body.get('description')
     return Response.json({ id: 'in_rent', status })
    case '/v1/invoiceitems':
     assert.equal(body.get('amount'), '310000')
     return Response.json({ id: 'ii_rent' })
    case '/v1/invoices/in_rent/finalize':
     status = 'open'
     return Response.json({ id: 'in_rent', status, hosted_invoice_url: url, amount_remaining: 310000 })
    case '/v1/invoices/in_rent':
     if (init?.method === 'POST') applicationFee = Number(body.get('application_fee_amount'))
     return Response.json({ id: 'in_rent', livemode: false, status, automatic_tax: { enabled: false }, amount_due: 310000, hosted_invoice_url: url, currency: 'usd', description, metadata, customer_email: 'tenant@mail-fixture.blawby.com',
      amount_paid: status === 'paid' ? 310000 : 0, amount_remaining: status === 'paid' ? 0 : 310000, status_transitions: { paid_at: created },
      payments: { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_rent' } }] } })
    case '/v1/charges/ch_rent':
     return Response.json({ id: 'ch_rent', livemode: false, currency: 'usd', payment_intent: 'pi_rent', amount: 310000,
      created, receipt_url: 'https://pay.stripe.com/receipts/rent', billing_details: {} })
    case '/v1/payment_intents/pi_rent':
     return Response.json({ id: 'pi_rent', currency: 'usd', created, status: 'succeeded',
      latest_charge: { id: 'ch_rent', amount: 310000, amount_captured: 310000, application_fee_amount: applicationFee, created, receipt_url: 'https://pay.stripe.com/receipts/rent', billing_details: { email: null } } })
    default: return null
   }
  }, {})
  const input = { organizationId: ORG, bookingId: 'manual-rent', periodStart: '2026-01-01' }
  assert.deepEqual(await openStayRentInvoice(db, env, input), { pay_url: url })
  assert.deepEqual(await openStayRentInvoice(db, env, input), { pay_url: url })
  assert.deepEqual(await owes(), [310000, 280000])
  status = 'paid'
  for (const id of ['evt_rent_paid', 'evt_rent_paid_again']) await processPaymentEvent(db, getStripe(env), {
   id, type: 'invoice.paid', livemode: false, account: 'acct_seller', data: { object: { id: 'in_rent' } },
  } as unknown as Stripe.Event, env)
  assert.deepEqual(await owes(), [280000])
  assert.deepEqual((await db.prepare("SELECT status FROM tasks WHERE subject_id='manual-rent' ORDER BY due_at").all()).results, [{ status: 'done' }, { status: 'open' }])
  assert.deepEqual((await db.prepare("SELECT captured_amount, created_at FROM payments WHERE subject_id='manual-rent'").all()).results,
    [{ captured_amount: 310000, created_at: NOW }])
  await events.drain(env, 'payment.captured')
  assert.equal(applicationFee, mode === 'standard' ? 4340 : 0)
  assert.deepEqual(stripeCalls.billed, mode === 'standard' ? [] : ['krabiclaw_captured_volume:310000'])
  assert.deepEqual((await db.prepare("SELECT conversation_id FROM messages WHERE event_name='payment.payment_captured'").all()).results,
    [{ conversation_id: 'rent-conversation' }])
 } finally { await runtime.dispose() }
})

for (const mode of ['standard', 'separate'] as const) test(`an existing split-rent lease authorizes each remaining installment and reminders honor tenant unsubscribe (${mode})`, { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = { ...stripeEnv(bootEnv), NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
    NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_proof', STRIPE_PAYMENTS_METHOD_CONFIGURATION: 'pmc_proof' } as CloudflareEnv
  const month = new Date()
  month.setUTCDate(1)
  const day = (offset: number) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + offset, 1)).toISOString().slice(0, 10)
  const due = (offset: number) => day(offset).slice(0, 8) + '15'
  const bookingId = 'existing-manual-lease'
  await db.batch([
   db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('lease-plan','business',?,'active',1)").bind(ORG),
   db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,card_payments_status,fee_mode,stripe_refreshed_at,created_at,updated_at) VALUES('lease-account',?,'acct_seller',0,'US','ready','active',?,?,?,?)").bind(ORG, mode, NOW, NOW, NOW),
   db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','lease-home',?,'Garden flat','garden-flat','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('lease-variant',?,'lease-home','Night','host','host')").bind(ORG),
   db.prepare("INSERT INTO business_locations(id,organization_id,title,slug,status,timezone) VALUES('lease-site',?,'Garden Flat','garden-flat','active','UTC')").bind(ORG),
   db.prepare("INSERT INTO product_locations(organization_id,product_id,location_id,created_by,updated_by) VALUES(?,'lease-home','lease-site','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_stay_configs(product_id,organization_id,internal_name,location_id,created_by,updated_by) VALUES('lease-home',?,'Garden flat','lease-site','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_booking_configs(product_id,organization_id,unit,scheduling_mode,check_in_time,check_out_time,default_capacity,min_nights,created_by,updated_by) VALUES('lease-home',?,'nights','business','15:00','11:00',4,1,'host','host')").bind(ORG),
   db.prepare(`INSERT INTO bookings(id,organization_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,monthly_rate_minor,currency,rent_settings_json)
     VALUES(?,?,'lease-home','lease-variant',?,?,'UTC',1,1,0,0,'confirmed','{}',300000,100000,'USD',?)`).bind(bookingId, ORG, day(-2), day(3),
     JSON.stringify({ rent_due_day: 1, rent_schedule: { first_due_on: day(0), last_due_on: due(2), second_due_day: 15, second_amount_minor: 50000 } })),
   db.prepare(`INSERT INTO offline_payments(id,organization_id,booking_id,amount_minor,currency,method,paid_on,period_start,idempotency_key,created_at,created_by)
     VALUES('lease-month-opening',?,?,50000,'USD','other',?,?, 'lease-month-opening',?,'host'),
           ('lease-month-close',?,?,50000,'USD','other',?,?, 'lease-month-close',?,'host'),
           ('lease-next-first-half',?,?,50000,'USD','other',?,?, 'lease-next-first-half',?,'host'),
           ('lease-unassigned',?,?,25000,'USD','other',?,NULL,'lease-unassigned',?,'host'),
           ('lease-historical-cash',?,?,150000,'USD','cash',?,?,'lease-historical-cash',?,'host')`)
    .bind(ORG, bookingId, day(0), day(0), NOW, ORG, bookingId, day(0), due(0), NOW,
      ORG, bookingId, day(0), day(1), NOW, ORG, bookingId, day(0), NOW, ORG, bookingId, day(-1), day(-1), NOW),
   ...requestInsertQueries({ id: 'lease-conversation', kind: 'booking', organization_id: ORG, location_id: null, user_id: null, booking_id: bookingId,
     payload: threadPayloadForGuest({ name: 'Tenant', email: 'tenant@mail-fixture.blawby.com' }), created_at: NOW }).map(write => db.prepare(write.query).bind(...write.params)),
  ])
  await configureRentReminders(db, env, ORG, bookingId, true)
  const pending = () => db.prepare("SELECT id, due_at FROM scheduled_guest_messages WHERE booking_id=? AND template_title='Rent reminder' AND status='pending' ORDER BY due_at").bind(bookingId).all<{ id: string; due_at: string }>()
  const next = (await pending()).results.find(reminder => reminder.id.includes(due(1)))
  assert.ok(next)
  const body = (await rentReminderMessage(db, env, ORG, bookingId, next.id, next.due_at))?.body
  assert.match(body!, /Garden flat/)
  assert.match(body!, /\$250\.00/)
  assert.match(body!, /payment method agreed with your host/)
  const unsubscribe = new URL(body!.split('Turn off rent reminders:\n')[1]!)
  await unsubscribeRentReminders(db, env, ORG, bookingId, unsubscribe.searchParams.get('rentToken')!)
  assert.deepEqual((await pending()).results, [])
  const outbox = prepareScheduledGuestMessageList({ limit: 25, offset: 0 }, 'lease-conversation', null,
    { organizationId: ORG, actorId: 'host', manage: true })
  const readOutbox = async () => (await db.prepare(outbox.statement.query).bind(...outbox.statement.params).all<ScheduledGuestMessageRow>()).results
  const stopped = await readOutbox()
  const stoppedRow = stopped.find(row => row.id === next.id)
  assert.equal(stoppedRow?.status, 'cancelled')
  assert.equal(stoppedRow.error_code, 'rent_reminder_not_needed')
  assert.equal(stoppedRow.reason, null)
  const stoppedMessage = outbox.read(stopped, 'en').messages.find(row => row.id === next.id)
  assert.equal(stoppedMessage?.reason, 'This rent reminder is no longer needed.')
  assert.equal(await rentReminderMessage(db, env, ORG, bookingId, next.id, next.due_at), null)

  const scheduled: Array<{ invoice: string; due_at: string | null }> = []
  const voided: string[] = []
  let created = 0
  let paid = false
  let manual = false
  let manualInvoices = 0
  let manualStatus = 'draft'
  const fees = new Map<string, number>()
  const hostedRentUrl = 'https://invoice.stripe.com/i/lease-pre-due'
  let manualHostedUrl: string | null = hostedRentUrl
  const invoices = new Map<string, Record<string, string>>()
  let sessionMetadata: Record<string, string> = {}
  const session = () => ({ id: 'cs_lease', customer: 'cus_lease', setup_intent: 'seti_lease', status: 'complete', mode: 'setup', livemode: false, metadata: sessionMetadata, url: 'https://checkout.stripe.com/c/setup/proof' })
  fakeStripe(t, (request, init) => {
   const body = new URLSearchParams(String(init?.body))
   if (request.pathname === '/v1/customers') return Response.json({ id: 'cus_lease' })
   if (request.pathname === '/v1/checkout/sessions') {
    assert.equal(body.get('mode'), 'setup')
    sessionMetadata = Object.fromEntries([...body].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]))
    return Response.json({ ...session(), status: 'open' })
   }
   if (request.pathname === '/v1/checkout/sessions/cs_lease') return Response.json(session())
   if (request.pathname === '/v1/setup_intents/seti_lease') return Response.json({ id: 'seti_lease', status: 'succeeded', customer: 'cus_lease', payment_method: 'pm_lease' })
   if (request.pathname === '/v1/invoices') {
    if (manual) {
      manualInvoices++
      assert.equal(body.get('collection_method'), 'send_invoice')
      assert.equal(new Date(Number(body.get('due_date')) * 1000).toISOString(), day(2) + 'T23:59:00.000Z')
      return Response.json({ id: 'in_lease_pre_due', status: 'draft' })
    }
    assert.equal(body.get('collection_method'), 'charge_automatically')
    assert.equal(body.get('default_payment_method'), 'pm_lease')
    const invoice = `in_lease_${++created}`
    invoices.set(invoice, Object.fromEntries([...body].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value])))
    return Response.json({ id: invoice, status: 'draft', auto_advance: false })
   }
   if (request.pathname === '/v1/invoiceitems') {
    assert.equal(body.get('amount'), created === 1 ? '25000' : '50000')
    return Response.json({ id: 'ii_lease' })
   }
   if (request.pathname === '/v1/invoices/in_lease_pre_due/finalize' || request.pathname === '/v1/invoices/in_lease_pre_due') {
    if (request.pathname.endsWith('/finalize')) manualStatus = 'open'
    if (body.has('application_fee_amount')) fees.set('in_lease_pre_due', Number(body.get('application_fee_amount')))
    return Response.json({ id: 'in_lease_pre_due', status: manualStatus, hosted_invoice_url: manualHostedUrl, amount_due: 50000, amount_remaining: 50000, automatic_tax: { enabled: false } })
   }
   if (request.pathname.startsWith('/v1/invoices/in_lease_')) {
    const invoice = request.pathname.split('/').at(-1)!
    if (body.has('application_fee_amount')) fees.set(invoice, Number(body.get('application_fee_amount')))
    if (body.has('automatically_finalizes_at')) scheduled.push({ invoice, due_at: body.get('automatically_finalizes_at') })
    if (init?.method === 'DELETE') voided.push(invoice)
    if (invoice === 'in_lease_1' && paid) return Response.json({ id: invoice, status: 'paid', currency: 'usd', livemode: false,
      amount_paid: 25000, metadata: invoices.get(invoice), status_transitions: { paid_at: Math.floor(Date.now() / 1000) },
      payments: { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_lease_rent' } }] } })
    const charge = scheduled.find(item => item.invoice === invoice)
    return Response.json({ id: invoice, status: 'draft', collection_method: 'charge_automatically', auto_advance: Boolean(charge), automatic_tax: { enabled: false },
      automatically_finalizes_at: Number(charge?.due_at), amount_due: invoice === 'in_lease_1' ? 25000 : 50000, total: invoice === 'in_lease_1' ? 25000 : 50000 })
   }
   if (request.pathname === '/v1/payment_intents/pi_lease_rent') return Response.json({ id: 'pi_lease_rent', status: 'succeeded',
     currency: 'usd', created: Math.floor(Date.now() / 1000), latest_charge: { id: 'ch_lease_rent', amount: 25000, amount_captured: 25000, application_fee_amount: fees.get('in_lease_1') ?? 0, receipt_url: 'https://pay.stripe.com/receipts/lease', billing_details: {} } })
   return null
  }, {})
  const review = await rentState(db, ORG, bookingId)
  assert.ok(review)
  assert.equal(review.money.paid_minor, 175000)
  assert.equal(review.money.balance_minor, 125000)
  assert.ok(review.money.payments.some(payment => payment.period_start === day(-1) && payment.amount_minor === 150000))
  assert.deepEqual(review.periods.map(period => [period.due_on, period.paid_minor, period.proposed_paid_minor]), [
    [day(0), 50000, 0], [due(0), 50000, 0], [day(1), 50000, 0], [due(1), 25000, 25000], [day(2), 0, 0], [due(2), 0, 0],
  ])
  await inviteRentAutopay(db, env, { organizationId: ORG, bookingId, periodStart: due(1), idempotencyKey: 'lease-proof',
    reviewKey: await rentReviewKey(review.booking.version, review.periods) })
  assert.equal(created, 0, 'an invitation does not create a payable invoice')
  const setSecondAmount = (value: number) => db.prepare("UPDATE bookings SET rent_settings_json=json_set(rent_settings_json,'$.rent_schedule.second_amount_minor',?) WHERE id=?").bind(value, bookingId).run()
  await setSecondAmount(60000)
  await assert.rejects(processPaymentEvent(db, getStripe(env), {
    id: 'evt_stale_lease_schedule', type: 'checkout.session.completed', livemode: false, account: 'acct_seller', data: { object: session() },
  } as unknown as Stripe.Event, env), /schedule the tenant authorized/)
  assert.equal(created, 0)
  await setSecondAmount(50000)
  // The business changes its fee method before the tenant answers: their payment method is saved on the account that invited them, and stays there under its agreement.
  await db.batch([
   db.prepare("INSERT INTO payment_servicing_tenants(organization_id,stripe_account_id,livemode,fee_mode,retained_at) VALUES(?,'acct_seller',0,?,?)").bind(ORG, mode, NOW),
   db.prepare("UPDATE stripe_connected_accounts SET stripe_account_id='acct_replacement',fee_mode=? WHERE organization_id=?").bind(mode === 'standard' ? 'separate' : 'standard', ORG),
  ])
  for (const id of ['evt_lease_authorized', 'evt_lease_authorized_again']) await processPaymentEvent(db, getStripe(env), {
    id, type: 'checkout.session.completed', livemode: false, account: 'acct_seller', data: { object: session() },
  } as unknown as Stripe.Event, env)
  assert.deepEqual([...fees.values()], mode === 'standard' ? [350, 700, 700] : [])
  await db.batch([
   db.prepare("UPDATE stripe_connected_accounts SET stripe_account_id='acct_seller',fee_mode=? WHERE organization_id=?").bind(mode, ORG),
   db.prepare("DELETE FROM payment_servicing_tenants WHERE organization_id=?").bind(ORG),
  ])
  assert.deepEqual(scheduled.map(invoice => new Date(Number(invoice.due_at) * 1000).toISOString()), [due(1), day(2), due(2)].map(value => value + 'T09:00:00.000Z'))
  await db.prepare("UPDATE bookings SET rent_settings_json=json_remove(rent_settings_json,'$.reminder_opt_out_email') WHERE id=?").bind(bookingId).run()
  const scheduledReminder = await rentReminderMessage(db, env, ORG, bookingId, next.id, next.due_at)
  assert.match(scheduledReminder!.body, /scheduled an automatic payment of \$250\.00/)
  assert.deepEqual(scheduledReminder!.links.map(link => link.label), ['Turn off rent reminders'])
  paid = true
  await processPaymentEvent(db, getStripe(env), {
    id: 'evt_first_lease_payment', type: 'invoice.paid', livemode: false, account: 'acct_seller', data: { object: { id: 'in_lease_1' } },
  } as unknown as Stripe.Event, env)
  const collected = await rentState(db, ORG, bookingId)
  assert.equal(collected?.periods.find(period => period.period_start === day(1))?.paid_minor, 50000)
  assert.equal(collected?.periods.find(period => period.period_start === due(1))?.paid_minor, 50000)
  assert.equal(collected?.money.online_payments[0]?.captured_minor, 25000)
  assert.equal(await rentReminderMessage(db, env, ORG, bookingId, next.id, next.due_at), null)
  await stopRentAutopay(db, env, ORG, bookingId)
  assert.deepEqual(voided.sort(), ['in_lease_2', 'in_lease_3'])
  assert.ok(collected)
  manual = true
  await writeRentSetting(db, { organizationId: ORG, bookingId, version: collected.booking.version, key: 'collection_start', value: day(2) })
  await configureRentReminders(db, env, ORG, bookingId, true)
  const upcoming = (await pending()).results.find(reminder => reminder.id.includes(day(2)))
  assert.ok(upcoming)
  assert.ok(stopped.some(row => row.id === upcoming.id && row.status === 'cancelled'))
  assert.equal((await readOutbox()).find(row => row.id === upcoming.id)?.error_code, null)
  for (let attempt = 0; attempt < 2; attempt++) {
    const paymentRequest = await rentReminderMessage(db, env, ORG, bookingId, upcoming.id, upcoming.due_at)
    assert.ok(paymentRequest?.body.includes(hostedRentUrl))
  }
  assert.equal(manualInvoices, 1)
  const reminders = (await pending()).results.filter(reminder => reminder.id.includes(day(2)))
  assert.equal(reminders.length, 2)
  const failures = [
    { status: 'open', url: null, message: /no open payment link/ },
    { status: 'uncollectible', url: hostedRentUrl, message: /closed the rent invoice/ },
  ]
  for (const [index, failure] of failures.entries()) {
    const reminder = reminders[index]!
    manualStatus = failure.status
    manualHostedUrl = failure.url
    assert.equal((await sendDueOutbox(db, env, ORG, reminder.due_at)).failed, 1)
    const outcome = await db.prepare('SELECT status,error_code,reason FROM scheduled_guest_messages WHERE id=?').bind(reminder.id)
      .first<{ status: string; error_code: string; reason: string }>()
    assert.equal(outcome?.status, 'failed')
    assert.equal(outcome?.error_code, 'SCHEDULED_MESSAGE_DELIVERY_FAILED')
    assert.match(outcome?.reason ?? '', failure.message)
  }
 } finally { await runtime.dispose() }
})

/** A hand-entered lease or two-night stay, with Stripe answering for the business's account. */
async function handEnteredLease(t: TestContext, shortStayMinor?: number) {
  // Mid-month: a month's rent is owed once its first day has passed, so on the 1st the month that starts that day is not yet counted.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-15T12:00:00.000Z') })
 const { db, runtime, env: bootEnv } = await boot()
  const env = { ...stripeEnv(bootEnv), NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_proof', STRIPE_PAYMENTS_METHOD_CONFIGURATION: 'pmc_proof' } as CloudflareEnv
  const first = new Date()
  first.setUTCDate(1)
  const day = (offset: number) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + offset, 1)).toISOString().slice(0, 10)
  const month = day(0).slice(0, 8)
  const startsAt = shortStayMinor === undefined ? day(-2) : `${month}14`
  const endsAt = shortStayMinor === undefined ? day(3) : `${month}16`
  const bookingId = 'hand-entered-lease'
  await db.batch([
   db.prepare("UPDATE member SET role='owner' WHERE id='host-member'"),
   db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('ask-plan','business',?,'active',1)").bind(ORG),
   db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','ask-home',?,'Garden flat','garden-flat','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('ask-variant',?,'ask-home','Night','host','host')").bind(ORG),
   db.prepare("INSERT INTO business_locations(id,organization_id,title,slug,status,timezone) VALUES('ask-site',?,'Garden Flat','garden-flat','active','UTC')").bind(ORG),
   db.prepare("INSERT INTO product_locations(organization_id,product_id,location_id,created_by,updated_by) VALUES(?,'ask-home','ask-site','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_booking_configs(product_id,organization_id,unit,default_capacity,min_nights,scheduling_mode,created_by,updated_by) VALUES('ask-home',?,'nights',2,1,'business','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_stay_configs(product_id,organization_id,internal_name,location_id,created_by,updated_by) VALUES('ask-home',?,'Unit 4 back','ask-site','host','host')").bind(ORG),
   db.prepare(`INSERT INTO bookings(id,organization_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,monthly_rate_minor,currency)
     VALUES(?,?,'ask-home','ask-variant',?,?,'UTC',1,1,0,0,'confirmed','{}',?,?,'USD')`).bind(bookingId, ORG, startsAt, endsAt, shortStayMinor ?? 500000, shortStayMinor === undefined ? 100000 : null),
   ...requestInsertQueries({ id: 'ask-conversation', kind: 'booking', organization_id: ORG, location_id: null, user_id: null, booking_id: bookingId,
     payload: threadPayloadForGuest({ name: 'Tenant', email: 'tenant@mail-fixture.blawby.com' }), created_at: NOW }).map(write => db.prepare(write.query).bind(...write.params)),
  ])
  await writeExistingPaymentTasks(db, ORG, { write: true })
  const connectStripe = () => db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,card_payments_status,fee_mode,stripe_refreshed_at,created_at,updated_at) VALUES('ask-account',?,'acct_seller',0,'US','ready','active','standard',?,?,?)").bind(ORG, NOW, NOW, NOW).run()
  type Invoice = { id: string; status: string; amount: number; fee: number; collection_method: string; auto_advance: boolean; at: number | null; description: string; metadata: Record<string, string>; processing?: boolean; paid_before_void?: boolean; void_refused?: boolean }
  const invoices = new Map<string, Invoice>()
  const refusal = { message: '', finalize: false }
  const dispute = { status: 'needs_response', amount: 0 }
  /** How the tenant's saved payment method pays. */
  const method = { type: 'us_bank_account' }
  /** How Stripe answers a new refund. */
  const refunding = { status: 'succeeded' }
  const refunds: { amount: number; status: string; fee: boolean; payment_intent: string; metadata: Record<string, string> }[] = []
  const feeReturns: { amount: number; metadata: Record<string, string> }[] = []
  /** What another person does while Stripe makes the page for authorizing payments. */
  const meanwhile: { run?: () => Promise<unknown> } = {}
  const sessions = new Map<string, { id: string; status: string; metadata: Record<string, string> }>()
  const metadataOf = (body: URLSearchParams) => Object.fromEntries([...body].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]))
  const sessionBody = (session: { id: string; status: string; metadata: Record<string, string> }) => ({ ...session, mode: 'setup', customer: 'cus_ask', setup_intent: 'seti_ask', livemode: false, url: `https://checkout.stripe.com/c/setup/${session.id}` })
  const invoiceBody = (invoice: Invoice) => ({ id: invoice.id, status: invoice.status, livemode: false, currency: 'usd', collection_method: invoice.collection_method, auto_advance: invoice.auto_advance, automatic_tax: { enabled: false },
    amount_due: invoice.amount, amount_paid: invoice.status === 'paid' ? invoice.amount : 0, amount_remaining: invoice.status === 'paid' ? 0 : invoice.amount, hosted_invoice_url: invoice.status === 'draft' ? null : `https://invoice.stripe.com/i/${invoice.id}`,
    description: invoice.description, metadata: invoice.metadata, status_transitions: { paid_at: Math.floor(Date.now() / 1000) }, payments: { data: [invoice.processing ? { status: 'open', payment: { type: 'payment_intent', payment_intent: { id: `pi_${invoice.id}`, status: 'processing' } } } : { status: 'paid', payment: { type: 'payment_intent', payment_intent: `pi_${invoice.id}` } }] } })
  // Stripe answers a repeated idempotency key with what it answered first, whatever has become of the object since.
  const answered = new Map<string, unknown>()
  fakeStripe(t, async (request, init) => {
   const key = new Headers(init?.headers).get('idempotency-key')
   // Time passes at Stripe, so the rows written around each call keep their order.
   t.mock.timers.tick(1000)
   if (key && answered.has(key)) return Response.json(answered.get(key))
   const answer = respond(request, init)
   if (request.pathname === '/v1/checkout/sessions') await meanwhile.run?.()
   if (key && answer?.ok) answered.set(key, await answer.clone().json())
   return answer
  }, {})
  const respond = (request: URL, init: RequestInit | undefined): Response | null => {
   const body = new URLSearchParams(String(init?.body ?? ''))
   const [, , resource, id, action] = request.pathname.split('/')
   if (resource === 'customers') return Response.json({ id: 'cus_ask' })
   if (resource === 'invoiceitems' && refusal.message) return Response.json({ error: { type: 'invalid_request_error', message: refusal.message } }, { status: 400 })
   if (resource === 'invoiceitems') { invoices.get(body.get('invoice')!)!.amount += Number(body.get('amount')); return Response.json({ id: 'ii_ask' }) }
   if (resource === 'setup_intents') return Response.json({ id: 'seti_ask', status: 'succeeded', customer: 'cus_ask', payment_method: 'pm_ask' })
   if (resource === 'checkout') {
    const known = sessions.get(request.pathname.split('/')[4]!)
    if (known && request.pathname.endsWith('/expire')) known.status = 'expired'
    const session = known ?? { id: `cs_${sessions.size + 1}`, status: 'open', metadata: metadataOf(body) }
    sessions.set(session.id, session)
    return Response.json(sessionBody(session))
   }
   if (resource === 'payment_intents' && id?.startsWith('pi_in_')) {
    const invoice = invoices.get(id.slice(3))!
    return Response.json({ id, status: 'succeeded', currency: 'usd', created: Math.floor(Date.now() / 1000), latest_charge: { id: `ch_${invoice.id}`, amount: invoice.amount, amount_captured: invoice.amount, application_fee_amount: invoice.fee, created: Math.floor(Date.now() / 1000), receipt_url: 'https://pay.stripe.com/receipts/ask', billing_details: {}, payment_method_details: { type: method.type } } })
   }
   if (resource === 'invoice_payments') {
    const invoice = invoices.get(request.searchParams.get('payment[payment_intent]')?.slice(3) ?? '')
    return Response.json({ object: 'list', has_more: false, data: invoice ? [{ invoice: invoiceBody(invoice) }] : [] })
   }
   if (resource === 'charges' && id === 'ch_in_1') return Response.json({ id, currency: 'usd', payment_intent: 'pi_in_1', livemode: false, billing_details: {}, payment_method_details: { type: method.type } })
   if (resource === 'application_fees') {
    if (!id) return Response.json({ object: 'list', has_more: false, data: [{ id: 'fee_ask', refunds: { data: feeReturns.map(part => ({ metadata: part.metadata })) } }] })
    feeReturns.push({ amount: Number(body.get('amount')), metadata: metadataOf(body) })
    return Response.json({ id: `fr_${feeReturns.length}` })
   }
   if (resource === 'refunds') {
    if (!id) refunds.push({ amount: Number(body.get('amount')), status: refunding.status, fee: body.get('refund_application_fee') === 'true', payment_intent: body.get('payment_intent')!, metadata: metadataOf(body) })
    const made = id ? Number(id.slice(3)) : refunds.length, { fee: _, ...refund } = refunds[made - 1]!
    return Response.json({ id: `re_${made}`, currency: 'usd', created: Math.floor(Date.now() / 1000), ...refund })
   }
   if (resource !== 'invoices') return null
   if (!id) {
    const invoice = { id: `in_${invoices.size + 1}`, status: 'draft', amount: 0, fee: 0, collection_method: body.get('collection_method')!, auto_advance: false, at: null, description: body.get('description')!, metadata: metadataOf(body) }
    invoices.set(invoice.id, invoice)
    return Response.json(invoiceBody(invoice))
   }
   const invoice = invoices.get(id)!
   if (action === 'finalize' && refusal.finalize) return Response.json({ error: { type: 'invalid_request_error', message: 'Invoice finalization refused' } }, { status: 400 })
   if (action === 'finalize') invoice.status = 'open'
   if (action === 'void' && invoice.paid_before_void) {
    invoice.status = 'paid'
    return Response.json({ error: { type: 'invalid_request_error', message: 'You can only void open invoices.' } }, { status: 400 })
   }
   if (action === 'void' && invoice.void_refused) return Response.json({ error: { type: 'invalid_request_error', message: 'Stripe refused to void it' } }, { status: 400 })
   if (action === 'void') invoice.status = 'void'
   if (init?.method === 'DELETE') invoice.status = 'deleted'
   if (body.has('auto_advance')) invoice.auto_advance = body.get('auto_advance') === 'true'
   if (body.has('application_fee_amount')) invoice.fee = Number(body.get('application_fee_amount'))
   if (body.has('automatically_finalizes_at')) invoice.at = Number(body.get('automatically_finalizes_at'))
   return Response.json(invoiceBody(invoice))
  }
  const pay = async (id: string) => {
   invoices.get(id)!.status = 'paid'
   for (const event of [`evt_${id}`, `evt_${id}_again`]) await processPaymentEvent(db, getStripe(env), { id: event, type: 'invoice.paid', livemode: false, account: 'acct_seller', data: { object: { id } } } as unknown as Stripe.Event, env)
  }
  const access = { organizationId: ORG, actorId: 'host', manage: true }
  const owed = async () => (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.map(booking => ({ owed: booking.owed_minor, requested: booking.money_requested?.amount_minor ?? null }))
  const months = async () => (await rentState(db, ORG, bookingId))!.periods.map(period => period.paid_minor)
  const messages = async () => (await db.prepare("SELECT body FROM messages WHERE conversation_id='ask-conversation' AND dedupe_key LIKE '%:money-request:%' ORDER BY created_at, id").all<{ body: string }>()).results.map(row => row.body)

  const authorize = async (id: string) => {
   sessions.get(id)!.status = 'complete'
   for (const event of [`evt_${id}`, `evt_${id}_again`]) await processPaymentEvent(db, getStripe(env), { id: event, type: 'checkout.session.completed', livemode: false, account: 'acct_seller', data: { object: sessionBody(sessions.get(id)!) } } as unknown as Stripe.Event, env)
  }
  /** The invoice of every rent or request row that still waits to be paid. */
  const waiting = async () => (await db.prepare("SELECT json_extract(price_snapshot_json,'$.invoice_id') AS invoice FROM payments WHERE subject_id=? AND captured_amount=0 ORDER BY created_at, id").bind(bookingId).all<{ invoice: string }>()).results.map(row => row.invoice)
  /** What Today offers for a booking that owes. */
  const card = async (id = bookingId) => {
   const plan = prepareToday({ slug: 'payments', userId: 'host', range: 'today', now: new Date(), staffAccessWrites: false, presentation: { env, event: new H3Event(new Request('https://proof.example/')) } })
   const { action, to } = (await plan.read(await db.batch(plan.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))).cards.find(entry => entry.id === `unpaid:${id}`)!
   return { title: action.title, detail: action.detail, to }
  }
  return { db, runtime, env, day, bookingId, connectStripe, invoices, sessions, method, refunds, refunding, feeReturns, meanwhile, waiting, refusal, dispute, pay, authorize, access, owed, months, messages, card }
}

test('money requested for a hand-entered lease pays its oldest month first, and a request for everything due authorizes the later months', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, pay, authorize, access, owed, months, messages, card } = await handEnteredLease(t)
 try {
  const editor = `/dashboard/payments/bookings/${bookingId}/payment`
  assert.deepEqual(await card(), { title: 'Set up payments', detail: '$3,000 to collect', to: '/dashboard/payments/billing/payments?from=today' })
  await connectStripe()
  assert.deepEqual(await card(), { title: 'Request money', detail: '$3,000 to collect', to: `${editor}?rent_action=request` })

  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'too-much', amount_minor: 500001 }), /at most \$5,000\.00/)
  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'too-little', amount_minor: 49 }), /minimum charge amount is \$0\.50/)
  assert.equal(invoices.size, 0)

  // Part of what is due: one plain link, sent once however often the send is repeated.
  for (let attempt = 0; attempt < 2; attempt++) {
   const sent = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'part', amount_minor: 150000, note: 'Thanks for staying on.' })
   assert.deepEqual([sent.amount_minor, sent.covers.length, sent.autopay_requested], [150000, 2, false])
  }
  assert.equal(invoices.size, 1)
  const [part, ...more] = await messages()
  assert.deepEqual(more, [])
  assert.match(part!, /^Thanks for staying on\.\n\nPayments requested \$1,500\.00 for Garden flat\./)
  assert.match(part!, /\n\nPay \$1,500\.00:\nhttps:\/\/invoice\.stripe\.com\/i\/in_1$/)
  assert.equal((await readUnpaidRow(db, ORG, bookingId))?.money_request_note, 'Thanks for staying on.')
  assert.deepEqual(await owed(), [{ owed: 300000, requested: 150000 }])
  const requested = await card()
  assert.match(requested.title, /^Money requested · /)
  assert.deepEqual([requested.detail, requested.to], ['$1,500', `${editor}?rent_action=history`])
  await pay('in_1')
  assert.deepEqual(await months(), [100000, 50000, 0, 0, 0])
  assert.deepEqual(await owed(), [{ owed: 150000, requested: null }])

  // Everything due: the tenant also authorizes the later months. What is due is charged once, the rest on its own dates.
  const all = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'all' })
  assert.deepEqual([all.amount_minor, all.autopay_requested], [150000, true])
  // A later month paid outside Stripe meanwhile takes nothing off what was requested for the earlier ones.
  await recordStayPayment(db, env, access, bookingId, { idempotency_key: 'last-month', amount_minor: 40000, method: 'cash', paid_on: day(0), period_start: day(2) })
  assert.match((await messages()).find(body => body !== part)!, /https:\/\/proof\.example\/rent-autopay\?booking_id=hand-entered-lease&session_id=cs_1/)
  assert.deepEqual(await owed(), [{ owed: 150000, requested: 150000 }])
  assert.equal(invoices.size, 1, 'nothing is charged before the tenant authorizes it')
  await authorize('cs_1')
  const collected = [...invoices.values()].slice(1).map(invoice => [invoice.collection_method, invoice.auto_advance, invoice.status, invoice.amount, invoice.at && new Date(invoice.at * 1000).toISOString().slice(0, 10)])
  assert.deepEqual(collected, [['charge_automatically', true, 'open', 150000, null], ['charge_automatically', true, 'draft', 100000, day(1)], ['charge_automatically', true, 'draft', 60000, day(2)]])
  await pay('in_2')
  assert.deepEqual(await months(), [100000, 100000, 100000, 0, 40000])
  assert.deepEqual(await owed(), [])
  assert.deepEqual([...invoices.values()].slice(2).map(invoice => invoice.status), ['draft', 'draft'])
  assert.deepEqual((await db.prepare("SELECT status, count(*) AS n FROM tasks WHERE subject_id=? GROUP BY status ORDER BY status").bind(bookingId).all()).results, [{ status: 'done', n: 3 }, { status: 'open', n: 2 }])
 } finally { await runtime.dispose() }
})

test('move-in costs are one charge on the day the stay starts, and the deposit in it is held, never earned, until it is returned', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, refunds, refunding, feeReturns, pay, authorize, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE stripe_connected_accounts SET fee_terms_version=?').bind(PAYMENTS_FEE_REFUND_TERMS_VERSION).run()
  const actor = { organizationId: ORG, actorId: 'host' }, principal = { organizationId: ORG, userId: 'host', role: 'owner' }
  // The lease starts next month and is set as the host sets it: first month, a deposit with a nonrefundable part.
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, actor, bookingId, { deposit_minor: 150000, deposit_nonrefundable_minor: 30000 })
  const sent = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true, charges: [{ label: 'Gate remote', amount_minor: 2500, note: 'One remote' }] })
  assert.deepEqual([sent.amount_minor, sent.deposit_minor, sent.covers.slice(1), sent.autopay_requested], [252500, 150000, ['Security deposit', 'Gate remote'], true])
  const page = async () => readRentRequestPage(db, env, bookingId, 'cs_1') as Promise<Exclude<Awaited<ReturnType<typeof readRentRequestPage>>, { status: 'replaced' }>>
  const opened = await page()
  assert.deepEqual([opened.status, opened.pay_url, opened.due_on, opened.total_minor, opened.lines.map(line => [line.amount_minor, line.note])],
   ['open', 'https://checkout.stripe.com/c/setup/cs_1', day(1), 252500, [[150000, '$300.00 is nonrefundable'], [100000, null], [2500, 'One remote']]])
  assert.deepEqual(await readRentRequestPage(db, env, bookingId, 'cs_other'), { status: 'replaced' })
  // Authorized today, it is charged only when the stay starts, with the fee on everything but the deposit.
  await authorize('cs_1')
  const moveIn = invoices.get('in_1')!
  assert.deepEqual([moveIn.status, moveIn.amount, new Date(moveIn.at! * 1000).toISOString().slice(0, 10), moveIn.fee], ['draft', 252500, day(1), Math.round(102500 * 0.014)])
  assert.equal((await page()).status, 'scheduled')
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)

  // The charge fails: nothing is held, and the tenant is shown where to pay another way. Then it is paid.
  t.mock.timers.setTime(Date.parse(`${day(1)}T10:00:00.000Z`))
  moveIn.status = 'open'
  await processPaymentEvent(db, getStripe(env), { id: 'evt_failed', type: 'invoice.payment_failed', created: Math.floor(Date.now() / 1000), livemode: false, account: 'acct_seller', data: { object: moveIn } } as unknown as Stripe.Event, env)
  const failed = await page()
  assert.deepEqual([failed.status, failed.pay_url], ['failed', 'https://invoice.stripe.com/i/in_1'])
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)
  await pay('in_1')
  assert.equal((await page()).status, 'paid')
  const held = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([held.held_minor, held.nonrefundable_minor, held.entries.map(entry => [entry.kind, entry.amount_minor, entry.method])], [120000, 30000, [['received', 150000, 'blawby_payment']]])
  const money = (await rentState(db, ORG, bookingId))!.money
  assert.equal(money.paid_minor, 100000, 'the deposit and the charge pay no rent')
  const earnings = async () => {
   const plan = preparePaymentPerformance(ORG, Number(day(1).slice(0, 4)), day(1).slice(0, 7), true)
   const month = plan.read(await executeBatch(db, plan.queries), ORG).months.find(row => row.month === day(1).slice(0, 7))!
   return [month.paid, month.refunded]
  }
  const summary = async () => { const [row] = (await paymentSummary(db, principal, `${day(0)}T00:00:00.000Z`, `${day(3)}T00:00:00.000Z`)).amounts as unknown as Record<string, number>[]; return [row!.captured_amount, row!.refunded_amount, row!.deposit_amount, row!.deposit_returned_amount] }
  assert.deepEqual(await earnings(), [132500, 0], 'rent, the charge and the nonrefundable part are earned the day they are paid')
  assert.deepEqual(await summary(), [102500, 0, 150000, 0])

  // At the end: part is kept with its reason, and the rest is refunded without a fee. A return approved before that was kept is refused.
  const { authorization_id: stale } = await requestDepositReturn(db, principal, bookingId, undefined)
  await approveRefundAuthorization(db, principal, stale)
  await recordDepositEntry(db, env, actor, bookingId, { kind: 'withheld', amount_minor: 20000, paid_on: day(1), note: 'Broken blind', idempotency_key: 'blind' })
  const { authorization_id: authorization, amount } = await requestDepositReturn(db, principal, bookingId, undefined)
  assert.equal(amount, 100000)
  await assert.rejects(refundPayment(db, getStripe(env), principal, stale, env), { statusCode: 409 })
  assert.deepEqual(refunds, [])
  await approveRefundAuthorization(db, principal, authorization)
  for (let attempt = 0; attempt < 2; attempt++) await refundPayment(db, getStripe(env), principal, authorization, env)
  assert.deepEqual(refunds.map(refund => [refund.amount, refund.fee, refund.payment_intent]), [[100000, false, 'pi_in_1']])
  const returned = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([returned.held_minor, returned.returned_minor, returned.withheld_minor, returned.nonrefundable_minor], [0, 100000, 20000, 30000])
  assert.equal((await rentState(db, ORG, bookingId))!.money.paid_minor, 100000, 'the return leaves the rent paid')
  assert.deepEqual(await earnings(), [152500, 0], 'only what was kept is earned at the end')
  assert.deepEqual(await summary(), [102500, 0, 150000, 100000])
  await assert.rejects(requestDepositReturn(db, principal, bookingId, undefined), /Nothing is held/)
  // The statement is one message, as it was written, however the home is named when it is sent again.
  await sendDepositStatement(db, env, actor, bookingId)
  await db.batch([db.prepare("UPDATE products SET name='Renamed flat' WHERE id='ask-home'"), db.prepare("UPDATE product_stay_configs SET internal_name='Renamed flat' WHERE product_id='ask-home'")])
  await sendDepositStatement(db, env, actor, bookingId)
  const statements = (await db.prepare("SELECT body FROM messages WHERE dedupe_key LIKE '%deposit-statement:%'").all<{ body: string }>()).results
  assert.equal(statements.length, 1)
  assert.match(statements[0]!.body, /^Your deposit for Garden flat\n/)
  assert.deepEqual(feeReturns, [])
  // Rent given back takes its own share of the fee with it, once however often it is approved.
  const paymentId = (await db.prepare("SELECT id FROM payments WHERE subject_id=? AND captured_amount>0").bind(bookingId).first<{ id: string }>())!.id
  const rent = await requestRefundAuthorization(db, principal, paymentId, 20000)
  await approveRefundAuthorization(db, principal, rent.authorization_id)
  refunding.status = 'pending'
  await refundPayment(db, getStripe(env), principal, rent.authorization_id, env)
  assert.deepEqual(feeReturns, [], 'no fee goes back for a refund the guest has not received')
  refunds[1]!.status = 'succeeded'
  const settled = { id: 're_2', object: 'refund', currency: 'usd', created: Math.floor(Date.now() / 1000), amount: refunds[1]!.amount, status: 'succeeded', payment_intent: 'pi_in_1', metadata: refunds[1]!.metadata }
  for (const id of ['evt_settled', 'evt_settled_again']) await processPaymentEvent(db, getStripe(env), { id, type: 'refund.updated', created: settled.created, livemode: false, account: 'acct_seller', data: { object: settled } } as unknown as Stripe.Event, env)
  assert.deepEqual([refunds.length, feeReturns.map(part => part.amount)], [2, [paymentApplicationFee('standard', 102500) - paymentApplicationFee('standard', 82500)]])
  await assert.rejects(requestRefundAuthorization(db, principal, paymentId, 82501), { statusCode: 409 })
 } finally { await runtime.dispose() }
})

test('move-in costs stay due on move-in and a failed finalization resumes the same invoice', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, authorize, access, refusal, waiting, pay } = await handEnteredLease(t)
 try {
  await connectStripe()
  const actor = { organizationId: ORG, actorId: 'host' }
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, actor, bookingId, { deposit_minor: 150000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  await authorize('cs_1')
  const moveIn = () => [...invoices.values()].filter(invoice => !invoice.metadata.blawby_period_start && !['deleted', 'void'].includes(invoice.status)).map(invoice => [invoice.amount, invoice.status, invoice.at && new Date(invoice.at * 1000).toISOString().slice(0, 10)])
  const page = async () => { const read = await readRentRequestPage(db, env, bookingId, 'cs_1'); return read.status === 'replaced' ? null : [read.status, read.total_minor, read.due_on] }
  assert.deepEqual(moveIn(), [[250000, 'draft', day(1)]])

  // The whole deposit is handed over before the stay starts: the rent still waits for that day.
  await recordDepositEntry(db, env, actor, bookingId, { kind: 'received', amount_minor: 150000, method: 'cash', paid_on: day(0), idempotency_key: 'cash' })
  assert.deepEqual([moveIn(), await page()], [[[100000, 'draft', day(1)]], ['scheduled', 100000, day(1)]])
  const entry = (await readBookingDeposit(db, ORG, bookingId))!.entries[0]!.id
  await deleteDepositEntry(db, env, actor, bookingId, entry)
  assert.deepEqual(moveIn(), [[250000, 'draft', day(1)]])

  // The day came and the charge failed. A lower deposit is charged in its place, and the same save again makes no second charge.
  t.mock.timers.setTime(Date.parse(`${day(1)}T10:00:00.000Z`))
  const [charged] = [...invoices.values()].filter(invoice => invoice.amount === 250000 && invoice.status === 'draft')
  charged!.status = 'open'
  await processPaymentEvent(db, getStripe(env), { id: 'evt_failed', type: 'invoice.payment_failed', created: Math.floor(Date.now() / 1000), livemode: false, account: 'acct_seller', data: { object: charged } } as unknown as Stripe.Event, env)
  refusal.finalize = true
  await assert.rejects(setBookingDeposit(db, env, actor, bookingId, { deposit_minor: 120000 }), /Invoice finalization refused/)
  const draft = [...invoices.values()].find(invoice => invoice.amount === 220000)!
  assert.deepEqual([draft.status, draft.auto_advance, (await waiting()).includes(draft.id)], ['draft', false, true])
  refusal.finalize = false
  for (let attempt = 0; attempt < 2; attempt++) await setBookingDeposit(db, env, actor, bookingId, { deposit_minor: 120000 })
  assert.deepEqual([moveIn(), await page()], [[[220000, 'open', null]], ['processing', 220000, day(1)]])
  assert.equal(draft.status, 'open')
  const secondCash = await recordDepositEntry(db, env, actor, bookingId, { kind: 'received', amount_minor: 20000, method: 'cash', paid_on: day(1), idempotency_key: 'second-cash' })
  assert.deepEqual(moveIn(), [[200000, 'open', null]])
  refusal.finalize = true
  await assert.rejects(deleteDepositEntry(db, env, actor, bookingId, secondCash.entry.id), /Invoice finalization refused/)
  // The removal is saved and its failure reported; removing it again only finishes the charge.
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)
  assert.deepEqual([moveIn(), await page()], [[[220000, 'draft', null]], ['processing', 220000, day(1)]])
  refusal.finalize = false
  await assert.rejects(deleteDepositEntry(db, env, actor, bookingId, secondCash.entry.id), /That deposit entry is not on this booking/)
  await assert.rejects(deleteDepositEntry(db, env, actor, bookingId, 'unknown-entry'), /That deposit entry is not on this booking/)
  assert.deepEqual(moveIn(), [[220000, 'open', null]])
  await pay([...invoices.values()].find(invoice => invoice.status === 'open' && invoice.amount === 220000)!.id)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 120000)
  t.mock.timers.tick(86_400_000)
  assert.deepEqual(await page(), ['paid', 220000, day(1)])
 } finally { await runtime.dispose() }
})

/** The database as one save uses it, with `meanwhile` committed just before the save's own batch. */
const racing = (db: D1Database, meanwhile: () => Promise<unknown>) => {
 let ran = false
 return new Proxy(db, { get(target, property) {
  if (property === 'batch') return async (statements: D1PreparedStatement[]) => {
   if (statements.length > 2 && !ran) { ran = true; await meanwhile() }
   return target.batch(statements)
  }
  const value = Reflect.get(target, property)
  return typeof value === 'function' ? value.bind(target) : value
 } })
}

test('a one-time charge paid through another request before the move-in charge is not charged again', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, authorize, pay, access, months } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 150000 })
  const charges = [{ label: 'Gate remote', amount_minor: 2500 }]
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true, charges })
  await authorize('cs_1')
  // The saved payment method is charged at 09:00. At 08:00 the host asks for the deposit and the charge another way, and the tenant pays at 08:30.
  t.mock.timers.setTime(Date.parse(`${day(1)}T08:00:00.000Z`))
  const changed = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'changed', amount_minor: 0, deposit: true, charges })
  assert.equal(changed.amount_minor, 152500)
  const scheduled = async () => (await db.prepare(`SELECT p.amount, line.value->>'$.kind' AS kind, json_extract(p.price_snapshot_json,'$.invoice_id') AS invoice FROM payments p, json_each(p.price_snapshot_json,'$.request.covers') line
    WHERE p.subject_id=? AND p.captured_amount=0 AND json_extract(p.price_snapshot_json,'$.autopay_session_id')='cs_1'`).bind(bookingId).all<{ amount: number; kind: string; invoice: string }>()).results
  const [waiting] = await scheduled()
  assert.deepEqual([waiting!.amount, waiting!.kind], [100000, 'rent'], 'the rent is still charged at 09:00 while the request waits')
  assert.equal((await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings[0]!.money_requested?.amount_minor, 152500)
  const hosted = [...invoices.values()].find(invoice => invoice.status === 'open')!
  t.mock.timers.setTime(Date.parse(`${day(1)}T08:30:00.000Z`))
  await pay(hosted.id)
  const rows = await scheduled()
  assert.deepEqual(rows.map(row => [row.amount, row.kind]), [[100000, 'rent']])
  const charge = invoices.get(rows[0]!.invoice)!
  assert.deepEqual([charge.status, charge.auto_advance, charge.amount, new Date(charge.at! * 1000).toISOString().slice(0, 10)], ['draft', true, 100000, day(1)])
  t.mock.timers.setTime(Date.parse(`${day(1)}T10:00:00.000Z`))
  await pay(charge.id)
  assert.equal((await months())[0], 100000)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 150000)
  assert.equal((await db.prepare('SELECT sum(captured_amount) AS paid FROM payments WHERE subject_id=?').bind(bookingId).first('paid')), 252500)
 } finally { await runtime.dispose() }
})

test('a payment captured while the move-in charge is worked out stops that charge', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, authorize, pay, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 150000 })
  const charges = [{ label: 'Gate remote', amount_minor: 2500 }]
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true, charges })
  await authorize('cs_1')
  // The day came and the charge failed, so the host asks for all of it another way.
  t.mock.timers.setTime(Date.parse(`${day(1)}T10:00:00.000Z`))
  const failed = [...invoices.values()].find(invoice => invoice.amount === 252500)!
  failed.status = 'open'
  const changed = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'changed', amount_minor: 100000, deposit: true, charges })
  assert.deepEqual([changed.amount_minor, failed.status], [252500, 'void'])
  const hosted = [...invoices.values()].at(-1)!
  // The tenant pays just after the ledger the charge is worked out from was read.
  let paid = false
  const reading = new Proxy(db, { get(target, property) {
   if (property === 'batch') return async (statements: D1PreparedStatement[]) => {
    const results = await target.batch(statements)
    if (!paid) { paid = true; await pay(hosted.id) }
    return results
   }
   const value = Reflect.get(target, property)
   return typeof value === 'function' ? value.bind(target) : value
  } })
  await assert.rejects(refreshRentAutopay(reading, env, ORG, bookingId, null), { status: 409 })
  await refreshRentAutopay(db, env, ORG, bookingId, null)
  assert.deepEqual([...invoices.values()].filter(invoice => !invoice.metadata.blawby_period_start && ['open', 'draft'].includes(invoice.status)), [])
  assert.equal(await db.prepare('SELECT sum(captured_amount) AS paid FROM payments WHERE subject_id=?').bind(bookingId).first('paid'), 252500)
  assert.equal((await rentState(db, ORG, bookingId))!.money.paid_minor, 100000)
 } finally { await runtime.dispose() }
})

test('a deposit save that is refused or that Stripe cannot follow leaves the scheduled move-in charge in place', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, authorize, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 150000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  await authorize('cs_1')
  const scheduled = async () => {
   const { results } = await db.prepare("SELECT json_extract(price_snapshot_json,'$.invoice_id') AS id, amount FROM payments WHERE subject_id=? AND captured_amount=0 AND json_type(price_snapshot_json,'$.request') IS NOT NULL").bind(bookingId).all<{ id: string; amount: number }>()
   return results.map(row => [row.amount, invoices.get(row.id)!.status, invoices.get(row.id)!.auto_advance])
  }
  // A colleague changes the rent settings as the terms are saved: the terms are refused and the charge stands.
  const settings = () => db.prepare("UPDATE bookings SET rent_settings_json=json_set(rent_settings_json,'$.note',?) WHERE id=?").bind(crypto.randomUUID(), bookingId).run()
  await assert.rejects(setBookingDeposit(racing(db, settings), env, access, bookingId, { deposit_minor: 120000 }), { status: 409 })
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.required_minor, 150000)
  assert.deepEqual(await scheduled(), [[250000, 'draft', true]])
  // The batch itself fails.
  await assert.rejects(setBookingDeposit(racing(db, async () => { throw new Error('D1_ERROR: unavailable') }), env, access, bookingId, { deposit_minor: 120000 }), /unavailable/)
  assert.deepEqual(await scheduled(), [[250000, 'draft', true]])
  // Two managers save different terms at once: one is refused, and the charge is for the terms that were saved.
  await assert.rejects(setBookingDeposit(racing(db, () => setBookingDeposit(db, env, access, bookingId, { deposit_minor: 130000 })), env, access, bookingId, { deposit_minor: 120000 }), { status: 409 })
  const saved = (await readBookingDeposit(db, ORG, bookingId))!.required_minor!
  assert.deepEqual(await scheduled(), [[100000 + saved, 'draft', true]])
  // While the tenant's bank debit is under way nothing changes.
  const charge = [...invoices.values()].find(invoice => invoice.status === 'draft' && invoice.amount === 100000 + saved)!
  Object.assign(charge, { status: 'open', processing: true })
  await assert.rejects(setBookingDeposit(db, env, access, bookingId, { deposit_minor: 90000 }), /payment is processing/)
  await assert.rejects(recordStayPayment(db, env, access, bookingId, { idempotency_key: 'cash-rent', amount_minor: 100000, method: 'cash', paid_on: day(0), period_start: day(1) }), /payment is processing/)
  assert.deepEqual([charge.status, (await readBookingDeposit(db, ORG, bookingId))!.required_minor], ['open', saved])
  // Stripe refuses to close the old charge: it is still the one that collects, and the same save again replaces it.
  Object.assign(charge, { processing: false, void_refused: true })
  await assert.rejects(setBookingDeposit(db, env, access, bookingId, { deposit_minor: 90000 }), /refused to void/)
  assert.deepEqual((await scheduled()).sort(), [[190000, 'draft', false], [100000 + saved, 'open', true]].sort())
  charge.void_refused = false
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 90000 })
  assert.deepEqual([charge.status, await scheduled()], ['void', [[190000, 'draft', true]]])
 } finally { await runtime.dispose() }
})

test('recording or removing a stay payment closes the tenant’s rent invoice only once it is saved', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  const receipt = { method: 'cash', paid_on: day(0), period_start: day(-2) }
  const down = async () => { throw new Error('D1_ERROR: unavailable') }
  const receipts = async () => (await db.prepare("SELECT id, amount_minor FROM offline_payments WHERE booking_id=? ORDER BY created_at").bind(bookingId).all<{ id: string; amount_minor: number }>()).results
  const links = () => db.prepare("SELECT count(*) AS n FROM payments WHERE subject_id=? AND captured_amount=0").bind(bookingId).first('n')
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'first', amount_minor: 50000 })
  const first = invoices.get('in_1')!
  const cash = { ...receipt, idempotency_key: 'cash', amount_minor: 20000 }
  // The batch fails, then Stripe is still processing the tenant's payment: nothing is saved and the invoice stands.
  await assert.rejects(recordStayPayment(racing(db, down), env, access, bookingId, cash), /unavailable/)
  assert.deepEqual([first.status, await receipts(), await links()], ['open', [], 1])
  first.processing = true
  await assert.rejects(recordStayPayment(db, env, access, bookingId, cash), /payment is processing/)
  assert.deepEqual([first.status, await receipts()], ['open', []])
  // Stripe refuses to void it: the receipt is saved, the link is still shown as payable, and the same save again closes it.
  Object.assign(first, { processing: false, void_refused: true })
  await assert.rejects(recordStayPayment(db, env, access, bookingId, cash), /refused to void/)
  assert.deepEqual([first.status, (await receipts()).length, await links()], ['open', 1, 1])
  first.void_refused = false
  const { payment } = await recordStayPayment(db, env, access, bookingId, cash)
  assert.deepEqual([first.status, (await receipts()).length, await links()], ['void', 1, 0])

  t.mock.timers.tick(60_000)
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'second', amount_minor: 50000 })
  const second = invoices.get('in_2')!
  // The saved receipt sent again leaves a request made after it alone.
  await recordStayPayment(db, env, access, bookingId, cash)
  assert.equal(second.status, 'open')
  await assert.rejects(deleteStayPayment(racing(db, down), env, access, bookingId, payment.id), /unavailable/)
  assert.deepEqual([second.status, (await receipts()).length, await links()], ['open', 1, 1])
  second.processing = true
  await assert.rejects(deleteStayPayment(db, env, access, bookingId, payment.id), /payment is processing/)
  assert.deepEqual([second.status, (await receipts()).length], ['open', 1])
  Object.assign(second, { processing: false, void_refused: true })
  await assert.rejects(deleteStayPayment(db, env, access, bookingId, payment.id), /refused to void/)
  assert.deepEqual([second.status, await receipts(), await links()], ['open', [], 1])
  second.void_refused = false
  await deleteStayPayment(db, env, access, bookingId, payment.id)
  assert.deepEqual([second.status, await links()], ['void', 0])
 } finally { await runtime.dispose() }
})

test('the invoice minimum applies to the deposit and rent together', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, authorize, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 5000 })
  await recordStayPayment(db, env, access, bookingId, { idempotency_key: 'rent-paid', amount_minor: 99970, method: 'cash', paid_on: day(0), period_start: day(1) })
  const sent = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  assert.deepEqual([sent.amount_minor, sent.autopay_requested], [5030, true])
  await authorize('cs_1')
  assert.equal([...invoices.values()].find(invoice => !invoice.metadata.blawby_period_start)?.amount, 5030)
  const page = await readRentRequestPage(db, env, bookingId, 'cs_1')
  assert.equal(page.status === 'replaced' ? null : page.total_minor, 5030)
 } finally { await runtime.dispose() }
})

test('increasing authorized move-in costs requires the tenant to approve the revised total', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, authorize, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=300000 WHERE id=?').bind(day(1), day(4), bookingId).run()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 50000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'original', deposit: true })
  await authorize('cs_1')
  await assert.rejects(setBookingDeposit(db, env, access, bookingId, { deposit_minor: 80000 }), /tenant can approve the new amount/)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.required_minor, 50000)
  await stopRentAutopay(db, env, ORG, bookingId)
  assert.equal(invoices.get('in_1')!.status, 'deleted')
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 80000 })
  const beforeReplacement = invoices.size
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'revised', deposit: true })
  const page = await readRentRequestPage(db, env, bookingId, 'cs_2')
  assert.equal(page.status, 'open')
  assert.equal('total_minor' in page && page.total_minor, 180000)
  assert.deepEqual(await readRentRequestPage(db, env, bookingId, 'cs_1'), { status: 'replaced' })
  assert.equal(invoices.size, beforeReplacement)
  await authorize('cs_2')
  const replacement = [...invoices.values()][beforeReplacement]!
  assert.deepEqual([replacement.status, replacement.amount, replacement.auto_advance], ['draft', 180000, true])
 } finally { await runtime.dispose() }
})

test('a cash receipt replaces the hosted move-in link with the remaining balance in the same save', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, access, messages, refusal, pay } = await handEnteredLease(t, 50000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 30000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true, charges: [{ label: 'Gate remote', amount_minor: 2500 }] })
  const cash = { kind: 'received', amount_minor: 10000, method: 'cash', paid_on: day(0), idempotency_key: 'cash' }
  refusal.finalize = true
  await assert.rejects(recordDepositEntry(db, env, access, bookingId, cash), /Invoice finalization refused/)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)
  assert.equal(invoices.get('in_1')!.status, 'open')
  refusal.finalize = false
  const { entry } = await recordDepositEntry(db, env, access, bookingId, cash)
  await recordDepositEntry(db, env, access, bookingId, cash)
  const balance = (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings[0]!
  assert.equal(balance.money_requested?.amount_minor, 72500)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 10000)
  assert.equal(invoices.get('in_1')!.status, 'void')
  await processPaymentEvent(db, getStripe(env), {
   id: 'evt_closed_request_failure', type: 'invoice.payment_failed', created: Math.floor(Date.now() / 1000), livemode: false, account: 'acct_seller',
   data: { object: { id: 'in_1', metadata: invoices.get('in_1')!.metadata } },
  } as unknown as Stripe.Event, env)
  const [replacement] = [...invoices.values()].filter(invoice => invoice.status === 'open')
  assert.equal(replacement!.amount, 72500)
  const sent = await messages()
  assert.equal(sent.length, 2)
  assert.ok(sent.some(message => message.endsWith(`Pay $725.00:\nhttps://invoice.stripe.com/i/${replacement!.id}`)))
  await deleteDepositEntry(db, env, access, bookingId, entry.id)
  await assert.rejects(deleteDepositEntry(db, env, access, bookingId, entry.id), /That deposit entry is not on this booking/)
  const restored = (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings[0]!
  assert.equal(restored.money_requested?.amount_minor, 82500)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)
  assert.equal(replacement!.status, 'void')
  const [open] = [...invoices.values()].filter(invoice => invoice.status === 'open')
  assert.equal(open!.amount, 82500)
  await pay(open!.id)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 30000)
  assert.equal((await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.length, 0)
 } finally { await runtime.dispose() }
})

test('changing deposit terms preserves the hosted rent and one-time charges', { timeout: 120_000 }, async t => {
 const { db, runtime, env, bookingId, connectStripe, invoices, access, messages } = await handEnteredLease(t, 50000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 30000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true, charges: [{ label: 'Spare key', amount_minor: 2500 }] })
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 25000, deposit_nonrefundable_minor: 5000 })
  const balance = (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings[0]!
  assert.equal(balance.money_requested?.amount_minor, 77500)
  assert.deepEqual([...invoices.values()].map(invoice => [invoice.status, invoice.amount]), [['void', 82500], ['open', 77500]])
  assert.ok((await messages()).some(message => message.includes('Spare key: $25.00') && message.endsWith('https://invoice.stripe.com/i/in_2')))
 } finally { await runtime.dispose() }
})

test('a deposit request sent under the old terms while they are being saved stops the save', { timeout: 120_000 }, async t => {
 const { db, runtime, env, bookingId, connectStripe, invoices, access, pay } = await handEnteredLease(t, 50000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 30000 })
  const request = (key: string) => requestStayMoney(db, env, access, bookingId, { idempotency_key: key, amount_minor: 0, deposit: true })
  const open = async () => [(await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings[0]!.money_requested?.amount_minor, [...invoices.values()].filter(invoice => invoice.status === 'open').map(invoice => invoice.amount)]
  // A colleague sets the nonrefundable part while a save that does not name it is under way: theirs stays.
  await assert.rejects(setBookingDeposit(racing(db, () => setBookingDeposit(db, env, access, bookingId, { deposit_minor: 30000, deposit_nonrefundable_minor: 5000 })), env, access, bookingId, { deposit_minor: 25000 }), { status: 409 })
  const kept = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([kept.required_minor, kept.deposit_nonrefundable_minor], [30000, 5000])
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 30000, deposit_nonrefundable_minor: null })
  // Nothing was requested when the save began.
  await assert.rejects(setBookingDeposit(racing(db, () => request('first')), env, access, bookingId, { deposit_minor: 20000 }), { status: 409 })
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.required_minor, 30000)
  assert.deepEqual(await open(), [30000, [30000]])
  // The request the save was closing was replaced by another for the same deposit.
  await assert.rejects(setBookingDeposit(racing(db, () => request('second')), env, access, bookingId, { deposit_minor: null }), { status: 409 })
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.required_minor, 30000)
  assert.deepEqual(await open(), [30000, [30000]])
  // A refused save leaves the tenant's link payable.
  const [link] = [...invoices.values()].filter(invoice => invoice.status === 'open')
  const edited = () => db.prepare('UPDATE bookings SET version=version+1 WHERE id=?').bind(bookingId).run()
  await assert.rejects(setBookingDeposit(racing(db, edited), env, access, bookingId, { deposit_minor: 20000 }), { status: 409 })
  assert.deepEqual([link!.status, (await readBookingDeposit(db, ORG, bookingId))!.required_minor, await open()], ['open', 30000, [30000, [30000]]])
  // A saved one whose old link Stripe could not close says so, and the same save again closes it.
  link!.void_refused = true
  await assert.rejects(setBookingDeposit(db, env, access, bookingId, { deposit_minor: 20000 }), /refused to void/)
  assert.deepEqual(await open(), [20000, [30000, 20000]])
  link!.void_refused = false
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 20000 })
  assert.deepEqual([link!.status, await open()], ['void', [20000, [20000]]])
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: null })
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.required_minor, null)
  assert.deepEqual(await open(), [undefined, []])
  // The tenant pays the old link as the new request is saved: what they paid is recorded, and the new one is closed.
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 30000 })
  await request('third')
  const last = [...invoices.values()].at(-1)!
  last.paid_before_void = true
  await assert.rejects(setBookingDeposit(db, env, access, bookingId, { deposit_minor: 20000 }), /The guest paid the earlier request/)
  await pay(last.id)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 30000)
  assert.deepEqual([...invoices.values()].filter(invoice => invoice.status === 'open'), [])
 } finally { await runtime.dispose() }
})

test('a deposit is refunded only while its payment can be, and otherwise the business records how it went back', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, refunds, pay, authorize, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  const actor = { organizationId: ORG, actorId: 'host' }, principal = { organizationId: ORG, userId: 'host', role: 'owner' }
  await setBookingDeposit(db, env, actor, bookingId, { deposit_minor: 100000 })
  // Half was handed over in cash, so only the rest is asked for, now that the stay has started.
  await recordDepositEntry(db, env, actor, bookingId, { kind: 'received', amount_minor: 50000, method: 'cash', paid_on: day(0), idempotency_key: 'cash' })
  await assert.rejects(requestDepositReturn(db, principal, bookingId, undefined), /no longer be refunded through Blawby/)
  const sent = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'rest', deposit: true })
  assert.deepEqual([sent.amount_minor, sent.deposit_minor], [350000, 50000])
  await authorize('cs_1')
  await pay('in_1')
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 100000)
  // A bank debit can be refunded for 180 days: the online half only, and after that none of it.
  assert.equal((await requestDepositReturn(db, principal, bookingId, undefined)).amount, 50000)
  t.mock.timers.tick(181 * 86_400_000)
  await assert.rejects(requestDepositReturn(db, principal, bookingId, undefined), /no longer be refunded through Blawby/)
  const { deposit } = await recordDepositEntry(db, env, actor, bookingId, { kind: 'returned', amount_minor: 100000, method: 'bank_transfer', paid_on: new Date().toISOString().slice(0, 10), reference: 'Check 104', idempotency_key: 'back' })
  assert.deepEqual([deposit.held_minor, deposit.returned_minor, deposit.entries.at(-1)!.reference], [0, 100000, 'Check 104'])
  const back = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([back.held_minor, back.returned_minor], [0, 100000])
  assert.deepEqual(refunds, [])
 } finally { await runtime.dispose() }
})

test('an open move-in dispute blocks returns and a lost dispute takes its deposit share once', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, dispute, pay, access } = await handEnteredLease(t, 100000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 50000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  const principal = { organizationId: ORG, userId: 'host', role: 'owner' }
  const returnCash = { kind: 'returned', amount_minor: 50000, method: 'cash', paid_on: day(0), idempotency_key: 'cash-return' }
  const openedAt = Math.floor(Date.now() / 1000)
  const dispatch = (id: string, type: string, created = Math.floor(Date.now() / 1000), status = dispute.status) => processPaymentEvent(db, getStripe(env), {
   id, type, created, livemode: false, account: 'acct_seller', data: {
    object: { id: 'du_deposit', ...dispute, status, currency: 'usd', payment_intent: 'pi_in_1', livemode: false, reason: 'general', evidence_details: { due_by: null } },
   },
  } as unknown as Stripe.Event, env)
  dispute.amount = 150000
  await assert.rejects(dispatch('evt_dispute_open', 'charge.dispute.created', openedAt), /dispute arrived before its Blawby invoice payment/)
  await pay('in_1')
  await dispatch('evt_dispute_open', 'charge.dispute.created', openedAt)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 50000)
  await assert.rejects(requestDepositReturn(db, principal, bookingId, undefined), /Wait until the payment dispute is resolved/)
  await assert.rejects(recordDepositEntry(db, env, access, bookingId, returnCash), /Wait until the payment dispute is resolved/)
  await recordDepositEntry(db, env, access, bookingId, { kind: 'withheld', amount_minor: 12000, paid_on: day(0), note: 'Replaced a broken blind', idempotency_key: 'repair' })
  t.mock.timers.tick(86_400_000)
  dispute.status = 'lost'
  for (const id of ['evt_dispute_lost', 'evt_dispute_lost_again']) await dispatch(id, 'charge.dispute.closed')
  await dispatch('evt_dispute_open_delayed', 'charge.dispute.created', openedAt, 'needs_response')
  const deposit = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([deposit.held_minor, deposit.returned_minor, deposit.withheld_minor], [0, 38000, 12000])
  assert.equal(deposit.entries.find(entry => entry.kind === 'returned')!.paid_on, new Date((openedAt + 86400) * 1000).toISOString().slice(0, 10))
  await assert.rejects(requestDepositReturn(db, principal, bookingId, undefined), /Nothing is held/)
  await assert.rejects(recordDepositEntry(db, env, access, bookingId, returnCash), /Only what is held/)
  const lostAt = Math.floor(Date.now() / 1000)
  t.mock.timers.tick(2000)
  await recordDepositEntry(db, env, access, bookingId, { kind: 'received', amount_minor: 10000, method: 'cash', paid_on: day(0), idempotency_key: 'after-dispute' })
  await dispatch('evt_dispute_lost_delayed', 'charge.dispute.closed', lostAt)
  const replayed = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([replayed.held_minor, replayed.returned_minor, replayed.withheld_minor], [10000, 38000, 12000])
 } finally { await runtime.dispose() }
})

test('two deposit payments each return only what they hold and report the capture independently of earnings', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, pay, access, refunds } = await handEnteredLease(t, 10000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 20000, deposit_nonrefundable_minor: 5000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  await pay('in_1')
  t.mock.timers.tick(1000)
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 40000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'remaining-deposit', deposit: true })
  await pay('in_2')
  const transactions = preparePaymentTransactions(ORG, { from: day(0), through: day(1), all: true })
  const read = transactions.read(await executeBatch(db, transactions.queries), 'payments', { timezone: 'UTC', from: day(0), through: day(1) })
  assert.equal(read.payments.filter(row => row.kind === 'payment' && row.amount === 0)[0]!.captured_amount, 20000)
  const month = day(0).slice(0, 7)
  const performance = preparePaymentPerformance(ORG, Number(month.slice(0, 4)), month, true)
  const report = performance.read(await executeBatch(db, performance.queries), ORG)
  assert.equal(report.statistics.find(stat => stat.key === 'payments')?.display, '1')
  const principal = { organizationId: ORG, userId: 'host', role: 'owner' }
  const first = await requestDepositReturn(db, principal, bookingId, undefined)
  assert.equal(first.amount, 15000)
  await approveRefundAuthorization(db, principal, first.authorization_id)
  await refundPayment(db, getStripe(env), principal, first.authorization_id, env)
  const deposit = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([deposit.held_minor, deposit.nonrefundable_minor, deposit.returned_minor], [20000, 5000, 15000])
  assert.deepEqual(refunds.map(refund => [refund.amount, refund.payment_intent]), [[15000, 'pi_in_1']])
  assert.equal((await requestDepositReturn(db, principal, bookingId, undefined)).amount, 20000)
 } finally { await runtime.dispose() }
})

test('retained move-in payments still record refund and dispute outcomes after tenant deletion', { timeout: 120_000 }, async t => {
 const { db, runtime, env, bookingId, connectStripe, pay, access, refunds } = await handEnteredLease(t, 10000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 20000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  await pay('in_1')
  const paymentId = (await db.prepare('SELECT id FROM payments WHERE subject_id=? AND captured_amount>0').bind(bookingId).first<{ id: string }>())!.id
  await retainPaymentsForTenantDeletion(db, ORG)
  await db.prepare('DELETE FROM organization WHERE id=?').bind(ORG).run()
  assert.equal(await readBookingDeposit(db, ORG, bookingId), null)
  const event = { account: 'acct_seller', livemode: false, created: Math.floor(Date.now() / 1000) }
  refunds.push({ amount: 15000, status: 'succeeded', fee: false, payment_intent: 'pi_in_1', metadata: {} })
  await processPaymentEvent(db, getStripe(env), {
   ...event, id: 'evt_retained_refund', type: 'refund.created', data: { object: { id: 're_1' } },
  } as unknown as Stripe.Event, env)
  await processPaymentEvent(db, getStripe(env), {
   ...event, id: 'evt_retained_dispute', type: 'charge.dispute.closed', data: { object: {
    id: 'du_retained', status: 'lost', amount: 15000, currency: 'usd', payment_intent: 'pi_in_1', livemode: false, reason: 'general', evidence_details: { due_by: null },
   } },
  } as unknown as Stripe.Event, env)
  assert.equal((await requirePayment(db, ORG, paymentId)).refunded_amount, 15000)
  assert.deepEqual(await db.prepare('SELECT status, amount FROM payment_disputes WHERE payment_id=?').bind(paymentId).first(), { status: 'lost', amount: 15000 })
 } finally { await runtime.dispose() }
})

test('a direct refund that reaches the nonrefundable deposit reverses that income', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, refunds, pay, access } = await handEnteredLease(t, 10000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 20000, deposit_nonrefundable_minor: 5000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  await pay('in_1')
  const earnings = async () => {
   const plan = preparePaymentPerformance(ORG, Number(day(0).slice(0, 4)), day(0).slice(0, 7), true)
   const row = plan.read(await executeBatch(db, plan.queries), ORG).months.find(month => month.month === day(0).slice(0, 7))!
   return [row.paid, row.refunded]
  }
  assert.deepEqual(await earnings(), [15000, 0])
  const refundEvent = (id: string, number: number, type = 'refund.created') => processPaymentEvent(db, getStripe(env), {
   id, type, livemode: false, account: 'acct_seller', data: { object: { id: `re_${number}`, status: 'pending' } },
  } as unknown as Stripe.Event, env)
  for (const number of [1, 2]) {
   refunds.push({ amount: 15000, status: 'succeeded', fee: false, payment_intent: 'pi_in_1', metadata: {} })
   await refundEvent(`evt_direct_refund_${number}`, number)
  }
  await refundEvent('evt_direct_refund_again', 2)
  const deposit = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([deposit.held_minor, deposit.nonrefundable_minor, deposit.returned_minor], [0, 0, 20000])
  assert.deepEqual(await earnings(), [15000, 15000])
  const mistaken = await recordDepositEntry(db, env, access, bookingId, { kind: 'received', amount_minor: 5000, method: 'cash', paid_on: new Date().toISOString().slice(0, 10), idempotency_key: 'mistaken-cash' })
  await deleteDepositEntry(db, env, access, bookingId, mistaken.entry.id)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)
  refunds[0]!.status = 'requires_action'
  await refundEvent('evt_refund_needs_bank_details', 1, 'refund.updated')
  const reopened = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([reopened.held_minor, reopened.nonrefundable_minor, reopened.returned_minor], [10000, 5000, 5000])
  assert.deepEqual(await earnings(), [15000, 10000])
  refunds[0]!.status = 'failed'
  await refundEvent('evt_refund_failed', 1, 'refund.failed')
  const failed = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([failed.held_minor, failed.nonrefundable_minor, failed.returned_minor], [10000, 5000, 5000])
  t.mock.timers.tick(86_400_000)
  await processPaymentEvent(db, getStripe(env), {
   id: 'evt_disputed_remainder', type: 'charge.dispute.closed', created: Math.floor(Date.now() / 1000),
   livemode: false, account: 'acct_seller', data: { object: {
    id: 'du_remainder', status: 'lost', amount: 15000, currency: 'usd',
    payment_intent: 'pi_in_1', livemode: false, reason: 'general', evidence_details: { due_by: null },
   } },
  } as unknown as Stripe.Event, env)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.held_minor, 0)
  refunds[1]!.status = 'failed'
  await refundEvent('evt_second_refund_failed', 2, 'refund.failed')
  const afterDispute = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([afterDispute.held_minor, afterDispute.nonrefundable_minor, afterDispute.returned_minor], [10000, 5000, 5000])
  assert.deepEqual(await earnings(), [15000, 0])
 } finally { await runtime.dispose() }
})

test('a stale pending bank return leaves a failed refund terminal and the deposit available', { timeout: 120_000 }, async t => {
 const { db, runtime, env, bookingId, connectStripe, refunds, refunding, pay, access } = await handEnteredLease(t, 10000)
 try {
  await connectStripe()
  await setBookingDeposit(db, env, access, bookingId, { deposit_minor: 50000 })
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'move-in', deposit: true })
  await pay('in_1')
  const principal = { organizationId: ORG, userId: 'host', role: 'owner' }
  const { authorization_id: authorization } = await requestDepositReturn(db, principal, bookingId, undefined)
  await approveRefundAuthorization(db, principal, authorization)
  refunding.status = 'pending'
  await refundPayment(db, getStripe(env), principal, authorization, env)
  assert.equal((await readBookingDeposit(db, ORG, bookingId))!.returning_minor, 50000)
  const stripe = getStripe(env)
  const stale = await stripe.refunds.retrieve('re_1', {}, { stripeAccount: 'acct_seller' })
  refunds[0]!.status = 'failed'
  await processPaymentEvent(db, stripe, { id: 'evt_return_failed', type: 'refund.failed', livemode: false, account: 'acct_seller', data: { object: { id: 're_1' } } } as unknown as Stripe.Event, env)
  const paymentId = (await db.prepare('SELECT id FROM payments WHERE subject_id=? AND captured_amount>0').bind(bookingId).first<{ id: string }>())!.id
  await reconcileRefundState(db, stripe, await requirePayment(db, ORG, paymentId), stale, env)
  const { refunds: recorded } = await readPaymentDetails(db, ORG, paymentId)
  assert.deepEqual(recorded.map(row => [row.status, row.amount]), [['failed', 50000]])
  const deposit = (await readBookingDeposit(db, ORG, bookingId))!
  assert.deepEqual([deposit.returning_minor, deposit.held_minor], [0, 50000])
  assert.equal((await requestDepositReturn(db, principal, bookingId, undefined)).amount, 50000)
 } finally { await runtime.dispose() }
})

test('money can be requested before anything is due, and a later month is asked for with the authorization to collect the rest', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, pay, access, owed } = await handEnteredLease(t)
 try {
  await connectStripe()
  const upcoming = (ends: string, total: number, monthly: number | null) => db.prepare('UPDATE bookings SET starts_at=?,ends_at=?,total_minor=?,monthly_rate_minor=? WHERE id=?').bind(day(1), ends, total, monthly, bookingId).run()
  await upcoming(day(1).replace(/01$/, '05'), 15000, null)
  assert.deepEqual(await owed(), [])
  const stay = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'early' })
  assert.deepEqual([stay.amount_minor, stay.covers, stay.autopay_requested], [15000, ['Balance'], false])
  assert.deepEqual([...invoices.values()].map(invoice => [invoice.status, invoice.amount]), [['open', 15000]])
  await pay('in_1')
  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'again' }), /Nothing is left to pay/)
  // The same stay as a lease: its first month, less what was paid, and the later ones once the tenant authorizes them.
  await upcoming(day(4), 300000, 100000)
  const lease = await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'lease' })
  assert.deepEqual([lease.amount_minor, lease.covers.length, lease.autopay_requested], [85000, 1, true])
 } finally { await runtime.dispose() }
})

test('a guest with no email is not asked for money until they have one, and a new email leaves what they were sent payable', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, connectStripe, invoices, authorize, access, card } = await handEnteredLease(t)
 try {
  await connectStripe()
  const create = (idempotency_key: string, terms: Record<string, unknown>) => createStay(db, env, access, { product_id: 'ask-home', idempotency_key, adults: 1, guest_name: 'Nadia', ...terms })
  const refusedWith = (code: string, text: RegExp) => (error: { status: number; message: string; data: { code: string } }) => error.status === 409 && error.data.code === code && text.test(error.message)
  // A stay that costs nothing: nothing to pay is the reason, on the reservation and from the send.
  const free = await create('free', { check_in_date: day(5), check_out_date: day(5).replace(/01$/, '03'), total_minor: 0 })
  assert.equal(moneyRequest(await readUnpaidRow(db, ORG, free.id), true, env).refusal, 'paid')
  await assert.rejects(requestStayMoney(db, env, access, free.id, { idempotency_key: 'free' }), refusedWith('MONEY_NOT_REQUESTABLE', /Nothing is left to pay/))

  const { id } = await create('lease', { check_in_date: day(-1), check_out_date: day(3), monthly_rate_minor: 100000 })
  const edit = async (change: Record<string, unknown>) => updateStay(db, env, access, id, { version: (await getStay(db, access, id)).version, ...change }, 'en')
  const ask = (idempotency_key: string, amount_minor?: number) => requestStayMoney(db, env, access, id, { idempotency_key, amount_minor })
  const statuses = () => [...invoices.values()].map(invoice => [invoice.amount, invoice.status])
  const requested = async () => (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.find(booking => booking.booking_id === id)!.money_requested?.amount_minor ?? null
  assert.deepEqual(await card(id), { title: 'Add guest email', detail: '$2,000 to collect', to: `/dashboard/payments/bookings/${id}/guest?back=%2Fdashboard%2Fpayments` })
  // The refusal comes before anything is closed, and the first email closes nothing either: a link opened for a month stays payable.
  await openStayRentInvoice(db, env, { organizationId: ORG, bookingId: id, periodStart: day(-1) })
  await assert.rejects(ask('unreachable', 150000), refusedWith('GUEST_UNREACHABLE', /Add an email address/))
  await edit({ guest_email: 'nadia@mail-fixture.blawby.com' })
  assert.deepEqual(statuses(), [[100000, 'open']])
  assert.equal((await card(id)).title, 'Request money')

  await ask('part', 150000)
  await edit({ guest_email: 'nadia.new@mail-fixture.blawby.com' })
  assert.deepEqual(statuses(), [[100000, 'void'], [150000, 'open']])
  assert.equal(await requested(), 150000)
  // Another name is another tenant, whose rent the open request is not.
  await edit({ guest_name: 'Omar' })
  assert.deepEqual(statuses(), [[100000, 'void'], [150000, 'void']])

  // The same for a request that also authorizes later rent.
  assert.equal((await ask('all')).autopay_requested, true)
  await edit({ guest_email: 'omar@mail-fixture.blawby.com' })
  assert.equal(await requested(), 200000)
  await authorize('cs_1')
  assert.deepEqual([...invoices.values()].slice(2).map(invoice => [invoice.collection_method, invoice.amount, invoice.status]),
   [['charge_automatically', 200000, 'open'], ['charge_automatically', 100000, 'draft'], ['charge_automatically', 100000, 'draft']])
 } finally { await runtime.dispose() }
})

test('a guest with a Blawby account and no email is asked for the money alone', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, connectStripe, invoices, access } = await handEnteredLease(t)
 try {
  await connectStripe()
  const { id } = await createStay(db, env, access, { product_id: 'ask-home', idempotency_key: 'account', check_in_date: day(-1), check_out_date: day(3), adults: 1, guest_name: 'Nadia', monthly_rate_minor: 100000 })
  // What claiming the booking after paying on a link leaves: the guest's own account, and still no email on the reservation.
  await db.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES('nadia','Nadia','nadia@mail-fixture.blawby.com',1,0,0)").run()
  await db.prepare("UPDATE conversations SET user_id='nadia' WHERE booking_id=?").bind(id).run()
  const sent = await requestStayMoney(db, env, access, id, { idempotency_key: 'everything-due' })
  assert.deepEqual([sent.amount_minor, sent.autopay_requested], [200000, false])
  assert.deepEqual([...invoices.values()].map(invoice => [invoice.amount, invoice.status]), [[200000, 'open']])
 } finally { await runtime.dispose() }
})

test('a month of a stay has one open way to pay it at a time', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, refusal, pay, authorize, access, owed, months, messages } = await handEnteredLease(t)
 try {
  await connectStripe()
  const ask = (idempotency_key: string, amount_minor?: number) => requestStayMoney(db, env, access, bookingId, { idempotency_key, amount_minor })
  const open = () => [...invoices.values()].filter(invoice => invoice.status === 'open').map(invoice => [invoice.id, invoice.amount])
  const remind = (month: string) => rentReminderMessage(db, env, ORG, bookingId, `${rentReminderPrefix(bookingId)}${month}:3`, new Date().toISOString())
  const settings = async (value: Record<string, unknown>) => db.prepare("UPDATE bookings SET rent_settings_json=json_patch(coalesce(rent_settings_json,'{}'),?) WHERE id=?").bind(JSON.stringify(value), bookingId).run()

  // Stripe refuses the invoice: nothing is asked of the guest, and the stay takes a payment made outside Stripe.
  refusal.message = 'Invalid amount'
  await assert.rejects(ask('refused', 250000), /Invalid amount/)
  refusal.message = ''
  assert.deepEqual(await owed(), [{ owed: 300000, requested: null }])
  assert.deepEqual(await messages(), [])
  await recordStayPayment(db, env, access, bookingId, { idempotency_key: 'cash', amount_minor: 100000, method: 'cash', paid_on: day(-2), period_start: day(-2) })
  assert.deepEqual(await months(), [100000, 0, 0, 0, 0])
  assert.deepEqual(open(), [])

  // A reminder's link for a month, then a request that covers it: the request takes its place, and the next reminder carries the request.
  await settings({ collection_start: day(-1), reminders_enabled_at: NOW })
  assert.equal((await remind(day(0)))!.links[0]!.label, 'Pay $1,000.00')
  const [[link] = []] = open()
  await ask('both', 150000)
  assert.equal(invoices.get(link as string)!.status, 'void')
  const [[request] = [], ...others] = open()
  assert.deepEqual(others, [])
  const reminded = (await remind(day(0)))!
  assert.deepEqual(reminded.links[0], { label: 'Pay the $1,500.00 requested', url: `https://invoice.stripe.com/i/${request}` })
  for (const { label, url } of reminded.links) assert.ok(reminded.body.includes(`\n\n${label}:\n${url}`))
  await assert.rejects(openStayRentInvoice(db, env, { organizationId: ORG, bookingId, periodStart: day(0) }), /already requested/)
  assert.deepEqual(open(), [[request, 150000]])

  // The same key returns the request it made, unpaid or paid, and never makes another.
  const made = invoices.size
  assert.equal((await ask('both')).amount_minor, 150000)
  await pay(request as string)
  assert.deepEqual((await ask('both', 150000)).covers.length, 2)
  await assert.rejects(ask('both', 50000), /another amount/)
  assert.equal(invoices.size, made)
  assert.deepEqual(await months(), [100000, 100000, 50000, 0, 0])

  // Autopay charges the later months: a request asks for what it will not, and leaves its invoices alone.
  const review = (await rentState(db, ORG, bookingId))!
  await inviteRentAutopay(db, env, { organizationId: ORG, bookingId, periodStart: day(1), idempotencyKey: 'later-months', reviewKey: await rentReviewKey(review.booking.version, review.periods) })
  const invitation = await db.prepare("SELECT body FROM messages WHERE conversation_id='ask-conversation' AND body LIKE 'Set up automatic rent payments%'").first<{ body: string }>()
  assert.match(invitation!.body, /starting [A-Z][a-z]+ \d{1,2}, \d{4}\. Stripe/)
  await authorize('cs_1')
  const scheduled = () => [...invoices.values()].filter(invoice => invoice.auto_advance).map(invoice => [invoice.status, invoice.amount])
  assert.deepEqual(scheduled(), [['draft', 100000], ['draft', 100000]])
  await assert.rejects(ask('later-too', 50001), /at most \$500\.00/)
  assert.deepEqual([(await ask('overdue')).amount_minor, (await owed())[0]], [50000, { owed: 50000, requested: 50000 }])
  await pay([...invoices.keys()].at(-1)!)
  assert.deepEqual(await months(), [100000, 100000, 100000, 0, 0])
  assert.deepEqual(scheduled(), [['draft', 100000], ['draft', 100000]])
 } finally { await runtime.dispose() }
})

test('a request that is refused changes nothing the guest has, and one the database refused is sent when asked again', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, waiting, pay, access, owed, months, messages } = await handEnteredLease(t)
 try {
  await connectStripe()
  const ask = (idempotency_key: string, amount_minor?: number) => requestStayMoney(db, env, access, bookingId, { idempotency_key, amount_minor })
  const statuses = () => [...invoices.values()].map(invoice => invoice.status)
  for (const periodStart of [day(-2), day(-1)]) await openStayRentInvoice(db, env, { organizationId: ORG, bookingId, periodStart })

  // The guest is paying the second month: neither month's link is touched.
  invoices.get('in_2')!.processing = true
  await assert.rejects(ask('waiting', 200000), /payment is processing/)
  assert.deepEqual(statuses(), ['open', 'open'])
  assert.equal(await db.prepare('SELECT count(*) AS n FROM payments WHERE subject_id=? AND captured_amount=0').bind(bookingId).first('n'), 2)
  invoices.get('in_2')!.processing = false

  // The database refuses the message: the new invoice is closed and nothing is recorded as requested.
  await db.prepare("CREATE TRIGGER refuse_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'refused'); END").run()
  await assert.rejects(ask('again', 200000))
  assert.deepEqual(statuses(), ['void', 'void', 'void'])
  assert.deepEqual(await waiting(), [], 'no closed link is left as a way to pay')
  assert.deepEqual(await owed(), [{ owed: 300000, requested: null }])
  await db.prepare('DROP TRIGGER refuse_message').run()
  await ask('again', 200000)
  assert.deepEqual(statuses(), ['void', 'void', 'void', 'open'])
  assert.deepEqual(await owed(), [{ owed: 300000, requested: 200000 }])
  assert.match((await messages()).join(), /\/in_4$/)

  // What a month is left owing can itself be charged.
  await assert.rejects(ask('leaves-20-cents', 99980), /up to \$999\.50, or at least \$1,000\.00/)
  assert.deepEqual(statuses(), ['void', 'void', 'void', 'open'])

  // The request closed in Stripe's own dashboard: the reminder is refused with its reason and the wake goes on.
  invoices.get('in_4')!.status = 'void'
  await db.prepare("UPDATE bookings SET rent_settings_json=json_patch(coalesce(rent_settings_json,'{}'),?) WHERE id=?").bind(JSON.stringify({ collection_start: day(-1), reminders_enabled_at: `${day(-2)}T00:00:00.000Z` }), bookingId).run()
  const reminder = `${rentReminderPrefix(bookingId)}${day(-1)}:3`
  await db.prepare(`INSERT INTO scheduled_guest_messages(id,organization_id,product_id,booking_id,template_title,template_version,body,due_at,timezone,status,created_at,updated_at)
    VALUES(?,?,'ask-home',?,'Rent reminder',1,'Rent reminder',?,'UTC','pending',?,?)`).bind(reminder, ORG, bookingId, `${day(-1).slice(0, 8)}04T10:00:00.000Z`, NOW, NOW).run()
  assert.equal((await sendDueOutbox(db, env, ORG, new Date().toISOString())).failed, 1)
  assert.deepEqual(await db.prepare('SELECT status, reason FROM scheduled_guest_messages WHERE id=?').bind(reminder).first(), { status: 'failed', reason: 'Stripe closed the invoice for the money you requested. Request money again.' })

  // The guest pays the open request as another is about to replace it: the new one is closed, nothing is written, and the payment is recorded.
  await ask('third', 150000)
  invoices.get('in_5')!.paid_before_void = true
  const rows = () => db.prepare('SELECT * FROM payments WHERE subject_id=? ORDER BY id').bind(bookingId).all().then(read => read.results)
  const [before, said] = [await rows(), await messages()]
  await assert.rejects(ask('fourth', 200000), /The guest has just paid: Rent for .+, Rent for .+\. No new request was sent\./)
  assert.deepEqual(statuses().slice(4), ['paid', 'void'])
  assert.deepEqual([await rows(), await messages()], [before, said])
  await pay('in_5')
  assert.deepEqual(await months(), [100000, 50000, 0, 0, 0])

  // A request that replaced one the guest had, and did not reach them, does not read as requested on the first one's day.
  await ask('reached', 100000)
  assert.deepEqual(await owed(), [{ owed: 150000, requested: 100000 }])
  await assert.rejects(requestStayMoney(db, { ...env, EMAIL_DELIVERY_MODE: 'provider', EMAIL_FROM: 'Blawby <proof@example.com>', RESEND_API_KEY: '' } as CloudflareEnv, access, bookingId, { idempotency_key: 'not-reached', amount_minor: 120000 }), /could not be sent to the guest/)
  assert.deepEqual(await owed(), [{ owed: 150000, requested: null }])
 } finally { await runtime.dispose() }
})

test('a link Stripe will not close stops the request, and only that link stays a way to pay', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, waiting, access, owed } = await handEnteredLease(t)
 try {
  await connectStripe()
  for (const periodStart of [day(-2), day(-1)]) await openStayRentInvoice(db, env, { organizationId: ORG, bookingId, periodStart })
  invoices.get('in_2')!.void_refused = true
  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'stuck', amount_minor: 200000 }), /Stripe refused to void it/)
  assert.deepEqual([...invoices.values()].map(invoice => invoice.status), ['void', 'open', 'void'])
  assert.deepEqual(await waiting(), ['in_2'])
  assert.deepEqual(await owed(), [{ owed: 300000, requested: null }])
  // The new invoice cannot be closed either: the host still reads what stopped the request.
  await db.prepare("CREATE TRIGGER refuse_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'refused'); END").run()
  invoices.get('in_2')!.void_refused = false
  const create = invoices.set.bind(invoices)
  t.mock.method(invoices, 'set', (id: string, invoice: Parameters<typeof create>[1]) => create(id, { ...invoice, void_refused: true }))
  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'both', amount_minor: 200000 }), (error: Error) => /refused/.test(error.message) && !/void/.test(error.message) && error.cause instanceof AggregateError)
  assert.deepEqual(await waiting(), [])
 } finally { await runtime.dispose() }
})

for (const waiting of [false, true]) test(`authorizing later rent takes over an open link for a later month${waiting ? ', unless the guest is already paying it' : ''}`, { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, pay, authorize, access, months } = await handEnteredLease(t)
 try {
  await connectStripe()
  await db.prepare('UPDATE bookings SET rent_settings_json=? WHERE id=?').bind(JSON.stringify({ collection_start: day(1), reminders_enabled_at: NOW }), bookingId).run()
  assert.match((await rentReminderMessage(db, env, ORG, bookingId, `${rentReminderPrefix(bookingId)}${day(1)}:-3`, new Date().toISOString()))!.body, /in_1/)
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'due' })
  // All but five cents arrives outside Stripe, less than Stripe charges: it stays owed and the later months are still authorized.
  for (const [month, amount_minor] of [[day(-2), 100000], [day(-1), 100000], [day(0), 99995]] as const) await recordStayPayment(db, env, access, bookingId, { idempotency_key: month, amount_minor, method: 'bank_transfer', paid_on: day(0), period_start: month })
  invoices.get('in_1')!.processing = waiting
  await authorize('cs_1')
  assert.ok((await rentState(db, ORG, bookingId))!.settings.autopay?.activated_at)
  const charged = [...invoices.values()].filter(invoice => invoice.auto_advance).map(invoice => [invoice.status, invoice.amount, new Date(invoice.at! * 1000).toISOString().slice(0, 10)])
  assert.deepEqual(charged, [...(waiting ? [] : [['draft', 100000, day(1)]]), ['draft', 100000, day(2)]])
  assert.equal(invoices.get('in_1')!.status, waiting ? 'open' : 'void')
  if (waiting) {
   invoices.get('in_1')!.processing = false
   await pay('in_1')
  }
  assert.deepEqual(await months(), [100000, 100000, 99995, waiting ? 100000 : 0, 0])
 } finally { await runtime.dispose() }
})

test('a request the tenant has not answered does not lock the lease, and changing the lease withdraws it', { timeout: 120_000 }, async t => {
 const { db, runtime, env, day, bookingId, connectStripe, invoices, sessions, meanwhile, waiting, authorize, access, owed } = await handEnteredLease(t)
 try {
  await connectStripe()
  const raise = async (monthly_rate_minor: number) => updateStay(db, env, access, bookingId, { version: (await getStay(db, access, bookingId)).version, monthly_rate_minor }, 'en')
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'before' })
  await raise(110000)
  assert.equal(sessions.get('cs_1')!.status, 'expired')
  assert.deepEqual(await owed(), [{ owed: 330000, requested: null }])

  // The database refuses the request that takes an invitation's place: the closed invitation is not left as the money requested.
  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'replaced' })
  await db.prepare("CREATE TRIGGER refuse_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'refused'); END").run()
  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'refused', amount_minor: 50000 }), /refused/)
  await db.prepare('DROP TRIGGER refuse_message').run()
  assert.equal(sessions.get('cs_2')!.status, 'expired')
  assert.deepEqual([await owed(), await waiting()], [[{ owed: 330000, requested: null }], []])

  // Someone copies a month's link while the request for everything due is being made: that link stays the one way to pay the month.
  meanwhile.run = () => openStayRentInvoice(db, env, { organizationId: ORG, bookingId, periodStart: day(-2) })
  await assert.rejects(requestStayMoney(db, env, access, bookingId, { idempotency_key: 'crossed' }), /Rent changed/)
  meanwhile.run = undefined
  assert.deepEqual((await waiting()).map(id => invoices.get(id)!.status), ['open'])
  assert.deepEqual(await owed(), [{ owed: 330000, requested: null }])

  await requestStayMoney(db, env, access, bookingId, { idempotency_key: 'after' })
  // Until the tenant answers, a reminder carries the request even where the host collects rent, and an invitation does not take its place.
  await db.prepare("UPDATE bookings SET rent_settings_json=json_set(rent_settings_json,'$.reminders_enabled_at',?) WHERE id=?").bind(NOW, bookingId).run()
  assert.deepEqual((await rentReminderMessage(db, env, ORG, bookingId, `${rentReminderPrefix(bookingId)}${day(-1)}:3`, new Date().toISOString()))!.links[0], { label: 'Pay the $3,300.00 requested', url: `https://proof.example/rent-autopay?booking_id=${bookingId}&session_id=cs_4` })
  const review = (await rentState(db, ORG, bookingId))!
  await assert.rejects(inviteRentAutopay(db, env, { organizationId: ORG, bookingId, periodStart: day(1), idempotencyKey: 'instead', reviewKey: await rentReviewKey(review.booking.version, review.periods) }), /has not paid the money you requested/)
  assert.equal(sessions.get('cs_4')!.status, 'open')
  await authorize('cs_4')
  await assert.rejects(raise(120000), /Stop automatic rent payments/)
 } finally { await runtime.dispose() }
})

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const holdOf = (db: D1Database, id: string) => db.prepare('SELECT status, expires_at FROM payment_checkout_holds WHERE payment_id=?').bind(id).first<{ status: string; expires_at: string }>()
const stripeEnv = (env: CloudflareEnv) => ({ ...env, STRIPE_SECRET_KEY: 'sk_test_local_boundary', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', EMAIL_REPLY_SECRET: CHECKOUT_REPLY_SECRET } as CloudflareEnv)
/** Email goes to Resend, as in production. */
const resendEnv = (env: CloudflareEnv) => ({ ...env, EMAIL_DELIVERY_MODE: 'provider', RESEND_API_KEY: 're_test_local', EMAIL_FROM: 'Blawby <proof@example.com>' } as CloudflareEnv)
/** Resend's API: every email it is asked to send, as the request body sent it, and each one read back as sent. */
function resendOutbox(t: TestContext): string[] {
 const emails: string[] = []
 const realFetch = globalThis.fetch
 t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(request instanceof Request ? request.url : String(request))
  if (url.hostname !== 'api.resend.com') return realFetch(request, init)
  if (init?.method === 'POST') {
   emails.push(String(init.body))
   return Response.json({ id: `email-${emails.length}` })
  }
  const sent = JSON.parse(emails[Number(url.pathname.split('-').at(-1)) - 1]!) as { to: string[]; subject: string }
  return Response.json({ object: 'email', id: url.pathname.split('/').at(-1), message_id: '<email-proof@resend.example>', to: sent.to, subject: sent.subject, last_event: 'sent' })
 })
 return emails
}
/** The business's owner and administrator, who hear about its payouts and plan; its member does not. */
async function ownersAndAdmins(db: D1Database) {
 for (const role of ['owner', 'admin']) {
  await db.prepare('INSERT INTO user(id,name,email,emailVerified) VALUES(?,?,?,1)').bind(role, role, `${role}@mail-fixture.blawby.com`).run()
  await db.prepare('INSERT INTO member(id,organizationId,userId,role,createdAt) VALUES(?,?,?,?,1)').bind(`${role}-member`, ORG, role, role).run()
 }
}
const sentMail = (emails: string[]) => emails.map(body => JSON.parse(body) as { to: string[]; subject: string; html: string })

test('a card is authorized, booked, then captured, and an expired payment window stops confirmation before Stripe is asked', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  const statuses: Record<string, string> = { lapsed: 'requires_confirmation', direct: 'requires_confirmation', authenticating: 'requires_confirmation' }
  const expiryWhenAsked: Record<string, string> = {}
  const bookedWhenCaptured: Record<string, number> = {}
  const calls = fakeStripe(t, async (url, init) => {
   const [, , resource, id, action] = url.pathname.split('/')
   if (resource !== 'payment_intents' || init?.method !== 'POST') return null
   const paymentId = id!.slice(3)
   if (action === 'confirm') {
    expiryWhenAsked[paymentId] = (await holdOf(db, paymentId))!.expires_at
    statuses[paymentId] = paymentId === 'direct' ? 'requires_capture' : 'requires_action'
   }
   if (action === 'capture') bookedWhenCaptured[paymentId] = await db.prepare('SELECT count(*) n FROM payment_checkout_holds h JOIN bookings b ON b.id=h.converted_booking_id WHERE h.payment_id=?').bind(paymentId).first<number>('n') ?? 0
   return null
  }, statuses)
  const stripe = getStripe(env)
  const confirm = (id: string, claim: string) => confirmPayment(db, env, ORG, id, claim, { payment_method_id: 'pm_proof', total: 10000 }, 'https://payments.proof.example')

  // An expired purchase never reaches Stripe confirmation.
  const lapsed = await confirmable(db, 'lapsed', inMinutes(-1), inMinutes(-1))
  await assert.rejects(() => confirm('lapsed', lapsed), error => error instanceof HTTPError && error.statusCode === 409 && (error.data as { code: string }).code === 'payment_expired')
  assert.deepEqual(calls.confirm, [])
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 0)

  // Authorization leaves the checkout expiry alone. The money moves only after the booking exists.
  const directExpiry = inMinutes(15)
  const direct = await confirmable(db, 'direct', directExpiry, directExpiry)
  assert.deepEqual(await confirm('direct', direct), { status: 'succeeded', taken: false, client_secret: null, requires_action: false, bank_verification_url: null })
  assert.equal(expiryWhenAsked.direct, directExpiry)
  assert.deepEqual(bookedWhenCaptured, { direct: 1 })
  assert.equal((await holdOf(db, 'direct'))?.status, 'converted')
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 1)
  assert.equal((await requirePayment(db, ORG, 'direct')).captured_amount, 10000)

  // For 3DS, the browser gets the secret and the booking waits for the authorization webhook.
  await db.prepare("UPDATE product_sessions SET capacity=2 WHERE id='session'").run()
  const authExpiry = inMinutes(15)
  const authenticating = await confirmable(db, 'authenticating', authExpiry, authExpiry)
  assert.deepEqual(await confirm('authenticating', authenticating), { status: 'requires_action', taken: false, client_secret: 'pi_authenticating_secret', requires_action: true, bank_verification_url: null })
  assert.deepEqual(await holdOf(db, 'authenticating'), { status: 'active', expires_at: authExpiry })
  assert.equal((await requirePayment(db, ORG, 'authenticating')).subject_id, null)
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 1)
  assert.deepEqual(calls.capture, ['direct'])
  statuses.authenticating = 'requires_capture'
  const event = { id: 'evt_authorized', type: 'payment_intent.amount_capturable_updated', account: 'acct_seller', livemode: false, data: { object: { id: 'pi_authenticating', metadata: { blawby_payment_id: 'authenticating' } } } } as unknown as Stripe.Event
  await processPaymentEvent(db, stripe, event, env)
  assert.deepEqual(bookedWhenCaptured, { direct: 1, authenticating: 1 })
  assert.equal((await requirePayment(db, ORG, 'authenticating')).captured_amount, 10000)
  assert.deepEqual(calls.billed, [], 'checkout and webhook finish before meter delivery')
  await events.drain(env, 'payment.captured')
  assert.deepEqual(calls.billed, ['krabiclaw_captured_volume:10000', 'krabiclaw_captured_volume:10000'], 'each capture is billed on the business’s meter')
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 2)
 } finally { await runtime.dispose() }
})

test('a Standard installment uses finalized Stripe Tax, then its payment closes its Today task and a refund the host sends of it leaves it closed, through the payment webhooks (#2079), and a session\'s balance after its deposit closes when the host records it and follows its party size (#2179)', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  await db.prepare("INSERT INTO stripe_connected_customers VALUES('guest','acct_seller',0,'cus_guest',?)").bind(NOW).run()
  // A two-month stay booked on the site: its checkout froze the plan and paid January; February has begun unpaid.
  await db.batch([
   db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','home',?,'Garden flat','garden-flat','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('home-variant',?,'home','Night','host','host')").bind(ORG),
   db.prepare(`INSERT INTO bookings(id,organization_id,user_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,currency,channel,owner)
     VALUES('lease',?,'guest','home','home-variant','2026-01-01','2026-03-01','UTC',1,1,0,0,'confirmed','{}',200000,'USD','direct','app')`).bind(ORG),
   db.prepare(`INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,currency,amount,captured_amount,stripe_payment_intent_id,price_snapshot_json,created_at,updated_at)
     VALUES('january',?,'guest','acct_seller',0,'booking','lease','USD',100000,100000,'pi_january',?,?,?)`).bind(ORG, JSON.stringify({ title: 'Garden flat', stay: { timezone: 'UTC' }, price: { tax_behavior: 'exclusive' }, automatic_tax: true, fee_mode: 'standard',
     installments: [{ period_start: '2026-01-01', period_end: '2026-02-01', amount_minor: 100000 }, { period_start: '2026-02-01', period_end: '2026-03-01', amount_minor: 100000 }] }), '2025-12-20T00:00:00.000Z', '2025-12-20T00:00:00.000Z'),
  ])
  // Debts from before payment tasks were stored get theirs, one per thing still to pay.
  assert.deepEqual(await writeExistingPaymentTasks(db, ORG, { write: true }), { bookings: 1, dues: 1, owed_now: 1, open_tasks: 1 })
  const february = () => db.prepare('SELECT status FROM tasks WHERE dedupe_key = ?').bind('payment:lease:rent:2026-02-01').first<string>('status')
  const owes = async () => (await readUnpaid(db, { organizationId: ORG, role: 'owner' })).bookings.flatMap(booking => booking.items.map(item => [booking.booking_id, item.label, item.owed_minor]))
  assert.deepEqual([await february(), await owes()], ['open', [['lease', 'Rent for Feb 1 – Mar 1', 100000]]])

  const dueAt = Date.parse('2026-02-01T09:00:00.000Z')
  const created = dueAt / 1000
  const metadata = {
   blawby_booking_id: 'lease', blawby_payment_id: 'january', blawby_period_start: '2026-02-01',
   blawby_period_end: '2026-03-01', blawby_collect_at: String(dueAt),
  }
  const draft = { id: 'in_tax', object: 'invoice', livemode: false, currency: 'usd', status: 'draft', amount_paid: 0,
   amount_due: 100000, amount_remaining: 100000, auto_advance: false, automatic_tax: { enabled: true, status: null as string | null },
   default_payment_method: 'pm_proof', metadata, lines: { data: [{ amount: 100000 }] } }
  const revision = { ...draft, id: 'in_february', from_invoice: { invoice: draft.id } }
  let fee = 0, listReads = 0, paid = false
  const response = (invoice: typeof draft) => Response.json(invoice)
  const list = (data: (typeof draft)[]) => Response.json({ object: 'list', data, has_more: false })
  fakeStripe(t, (url, init) => {
   const body = new URLSearchParams(String(init?.body))
   if (url.pathname === '/v1/invoices' && init?.method === 'POST') {
    if (body.has('from_invoice[invoice]')) {
     assert.equal(body.get('from_invoice[invoice]'), draft.id)
     assert.equal(draft.automatic_tax.status, 'complete')
     return response(revision)
    }
    assert.equal(body.get('auto_advance'), 'false')
    assert.equal(body.get('metadata[blawby_collect_at]'), String(dueAt))
    return response(draft)
   }
   if (url.pathname === '/v1/invoiceitems') return Response.json({ object: 'invoiceitem', id: 'ii_february' })
   if (url.pathname === '/v1/invoices') {
    listReads++
    const status = url.searchParams.get('status')
    return list([draft, revision].filter(invoice => invoice.status === status && (invoice === draft || fee > 0)))
   }
   if (url.pathname === '/v1/invoices/in_tax/finalize') {
    assert.equal(body.get('auto_advance'), 'false')
    Object.assign(draft, { status: 'open', amount_due: 106625, amount_remaining: 106625, automatic_tax: { enabled: true, status: 'complete' } })
    return response(draft)
   }
   if (url.pathname === '/v1/invoices/in_february/finalize') {
    assert.equal(body.get('auto_advance'), 'false')
    assert.equal(fee, 1493)
    draft.status = 'void'
    Object.assign(revision, { status: 'open', amount_due: draft.amount_due, amount_remaining: draft.amount_due, automatic_tax: draft.automatic_tax })
    return response(revision)
   }
   if (url.pathname === '/v1/invoices/in_february') {
    if (init?.method === 'POST') {
     if (body.get('auto_advance') === 'true') {
      assert.equal(revision.status, 'open')
      assert.equal(revision.auto_advance, false)
      revision.auto_advance = true
     } else {
      assert.equal(body.get('default_payment_method'), 'pm_proof')
      fee = Number(body.get('application_fee_amount'))
     }
     return response(revision)
    }
    return Response.json({ ...revision, description: 'Garden flat, 2026-02-01 to 2026-03-01',
     ...(paid ? { status: 'paid', amount_paid: 106625, total_taxes: [{ amount: 6625 }], status_transitions: { paid_at: created },
      payments: { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_february' } }] } } : {}) })
   }
   if (url.pathname === '/v1/payment_intents/pi_february') return Response.json({ id: 'pi_february', object: 'payment_intent', livemode: false, created, currency: 'usd', amount: 106625, amount_received: 106625, status: 'succeeded',
    latest_charge: { id: 'ch_february', object: 'charge', amount: 106625, amount_captured: 106625, application_fee_amount: 1493, created, receipt_url: 'https://pay.stripe.com/receipts/february', billing_details: { email: null } }, metadata: {} })
   if (url.pathname === '/v1/refunds/re_february') return Response.json({ id: 're_february', object: 'refund', created: Math.floor(Date.now() / 1000), amount: 106625, currency: 'usd', status: 'succeeded', payment_intent: 'pi_february', reason: 'requested_by_customer', metadata: {} })
   if (url.pathname === '/v1/invoice_payments') {
    assert.equal(url.searchParams.get('payment[payment_intent]'), 'pi_february')
    assert.equal(url.searchParams.get('expand[0]'), 'data.invoice')
    return Response.json({ object: 'list', has_more: false, data: [{ invoice: revision }] })
   }
   return null
  }, { january: 'succeeded' })
  const stripe = getStripe(env)
  const deliver = (id: string, type: string, object: Record<string, unknown>) => processPaymentEvent(db, stripe, { id, type, account: 'acct_seller', livemode: false, data: { object } } as unknown as Stripe.Event, env)

  await scheduleStayInstallments(env, await requirePayment(db, ORG, 'january'), 'lease')
  assert.deepEqual(events.take('business.wake')?.body, { type: 'business.wake', organization_id: ORG, kind: 'checkout', due_at: dueAt })
  assert.equal(await dispatchStayCheckoutDeadlines(env, ORG, dueAt - 1), dueAt)
  assert.equal(draft.status, 'draft')
  assert.equal(await dispatchStayCheckoutDeadlines(env, ORG, dueAt), null)
  assert.deepEqual([draft.status, revision.status, revision.auto_advance, fee], ['void', 'open', true, 1493])
  await deliver('evt_declined', 'invoice.payment_failed', revision)
  assert.deepEqual(events.take('payment.financial')?.body, { type: 'payment.financial', organization_id: ORG, payment_id: 'january',
   notice: { kind: 'payment_failed', nativeId: revision.id, status: 'invoice.payment_failed', amount: 106625, hostedInvoiceId: revision.id } })
  assert.equal(await dispatchStayCheckoutDeadlines(env, ORG, dueAt + 1000), null)
  paid = true
  const deliverRefund = () => deliver('evt_re_february', 'refund.created', { id: 're_february', metadata: {} })
  await assert.rejects(deliverRefund, /Stripe refund arrived before its Blawby invoice payment/u)

  // Stripe collects February: its payment is recorded and its Today task closes in the same batch; a redelivery changes nothing.
  for (const id of ['evt_in_february', 'evt_in_february_again']) await deliver(id, 'invoice.paid', { id: 'in_february', metadata: {} })
  assert.equal(await db.prepare("SELECT count(*) n FROM payments WHERE subject_id = 'lease'").first('n'), 2)
  assert.deepEqual([await february(), await owes()], ['done', []])
  assert.deepEqual(await db.prepare("SELECT captured_amount,tax_amount FROM payments WHERE stripe_payment_intent_id='pi_february'").first(), { captured_amount: 106625, tax_amount: 6625 })
  const before = listReads
  await dispatchStayCheckoutDeadlines(env, ORG, dueAt + 2000)
  assert.equal(listReads, before)

  // February's money the host gave back is not owed again: a refund the host sends never creates a balance.
  await deliverRefund()
  await deliverRefund()
  assert.equal(await db.prepare("SELECT refunded_amount FROM payments WHERE stripe_payment_intent_id = 'pi_february'").first('refunded_amount'), 106625)
  assert.deepEqual([await february(), await owes()], ['done', []])

  // A table for two at $100 a guest, booked with a $50 deposit (#2179): the rest is one balance due on its day.
  await diningTables(db)
  // A seating three days out, within the booking horizon, with room for five.
  const soon = new Date(Date.now() + 3 * 86_400_000)
  soon.setUTCHours(13, 0, 0, 0)
  const sessionDay = soon.toISOString().slice(0, 10)
  await db.batch([
   db.prepare("INSERT INTO product_sessions(id,organization_id,product_id,location_id,timezone,starts_at,ends_at,capacity,status,created_by,updated_by) VALUES('soon-seating',?,'tables','dining','UTC',?,?,5,'scheduled','host','host')").bind(ORG, soon.toISOString(), new Date(soon.getTime() + 7_200_000).toISOString()),
   db.prepare("INSERT INTO member(id,organizationId,userId,role,createdAt) VALUES('owner-member',?,'other','owner',1)").bind(ORG),
   db.prepare("INSERT INTO product_publications(organization_id,product_id,published,created_by,updated_by) VALUES(?,'tables',1,'host','host')").bind(ORG),
  ])
  const terms = { ...TABLE_TERMS, payment: { ...TABLE_TERMS.payment, basis: 'per_guest', prepayment: { unit_amount: 5000, basis: 'per_booking', refundable: true } } }
  const opening = { id: 'deposit-request', kind: 'booking' as const, organization_id: ORG, location_id: 'dining', user_id: 'verified', booking_id: null, payload: threadPayloadForGuest({ name: 'Verified', email: 'verified@example.com', phone: '+12025550123' }), created_at: NOW }
  await db.batch(requestInsertQueries(opening).map(write => db.prepare(write.query).bind(...write.params)))
  const { bookingId: table } = await claimSessionCapacity(db, { websiteSource: null, policyJson: JSON.stringify(terms), env, organizationId: ORG, productId: 'tables', sessionId: 'soon-seating', productVariantId: 'table-variant', partySize: 2, userId: 'verified' })
  await nameConversationBooking(db, opening.id, table)
  await db.batch([
   db.prepare("UPDATE bookings SET total_minor = 20000, currency = 'USD' WHERE id = ?").bind(table),
   db.prepare(`INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,currency,amount,captured_amount,stripe_payment_intent_id,price_snapshot_json,created_at,updated_at)
     VALUES('table-deposit',?,'verified','acct_seller',0,'booking',?,'USD',5000,5000,'pi_table_deposit','{}',?,?)`).bind(ORG, table, NOW, NOW),
  ])
  await writeExistingPaymentTasks(db, ORG, { write: true })
  // Each fact read back by another path than the write: the stored total, the balance reader, Today's task and Unpaid on the day.
  const state = async () => {
   const facts = await readStayMoney(db, ORG, table)
   const unpaid = (await readUnpaid(db, { organizationId: ORG, role: 'owner' }, new Date(soon.getTime() + 86_400_000))).bookings.find(booking => booking.booking_id === table)
   return { total: await db.prepare('SELECT total_minor FROM bookings WHERE id = ?').bind(table).first('total_minor'), owed: facts && sessionBalance(facts).owed_minor,
    task: await db.prepare('SELECT status, due_at FROM tasks WHERE dedupe_key = ?').bind(`payment:${table}:balance`).first(), unpaid: unpaid?.owed_minor ?? 0 }
  }
  const due = `${sessionDay}T00:00:00.000Z`
  assert.deepEqual(await state(), { total: 20000, owed: 15000, task: { status: 'open', due_at: due }, unpaid: 15000 })
  // A deposit given back in full is not "Unpaid": the booking screen reads this status.
  const standing = async () => { const balance = sessionBalance((await readStayMoney(db, ORG, table))!); return [balance.payment_status, balance.paid_minor, balance.refunded_minor] }
  await db.prepare("UPDATE payments SET refunded_amount = 5000 WHERE id = 'table-deposit'").run()
  assert.deepEqual(await standing(), ['partial', 0, 5000])
  await db.prepare("UPDATE payments SET refunded_amount = 0 WHERE id = 'table-deposit'").run()
  // The host records the rest received at the table: the balance closes on Today; deleting the receipt owes it again.
  const manager = { organizationId: ORG, actorId: 'host', manage: true } as const
  const recorded = await recordSessionPayment(db, env, manager, table, { amount_minor: 15000, method: 'cash', paid_on: sessionDay, idempotency_key: 'table-cash' })
  assert.deepEqual([recorded.paid_minor, recorded.total_minor, recorded.payment_status], [20000, 20000, 'paid'])
  assert.deepEqual(await state(), { total: 20000, owed: 0, task: { status: 'done', due_at: due }, unpaid: 0 })
  await deleteSessionPayment(db, env, manager, table, recorded.payment.id)
  assert.deepEqual(await state(), { total: 20000, owed: 15000, task: { status: 'open', due_at: due }, unpaid: 15000 })

  // A third guest joins: the price is the frozen $100 a guest for three, nothing more is charged online, and the balance grows.
  const move = async (party: number, key: string) => moveBooking(db, env, (await getGuestRequest(db, opening.id))!, { userId: 'other' },
   { kind: 'booking', product_session_id: 'soon-seating', party_size: party, version: await db.prepare('SELECT version FROM bookings WHERE id = ?').bind(table).first<number>('version') }, key)
  assert.deepEqual(await move(3, 'party-three'), { changeStatus: 'moved' })
  assert.deepEqual(await state(), { total: 30000, owed: 25000, task: { status: 'open', due_at: due }, unpaid: 25000 })
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM payments WHERE subject_id = ?').bind(table).first('n'), 1)
  // Six do not fit the five seats: the move is refused and the total and the balance stay as they were.
  await assert.rejects(move(6, 'party-six'), (error: HTTPError) => error.statusCode === 409)
  assert.deepEqual(await state(), { total: 30000, owed: 25000, task: { status: 'open', due_at: due }, unpaid: 25000 })
  // Paid in full at the table, then down to one guest: the price is $100, what was paid stays paid, and nothing is owed or refunded.
  await recordSessionPayment(db, env, manager, table, { amount_minor: 25000, method: 'cash', paid_on: sessionDay, idempotency_key: 'table-cash-rest' })
  assert.deepEqual(await move(1, 'party-one'), { changeStatus: 'moved' })
  assert.deepEqual(await state(), { total: 10000, owed: 0, task: { status: 'done', due_at: due }, unpaid: 0 })
  assert.deepEqual(await db.prepare("SELECT party_size, (SELECT refunded_amount FROM payments WHERE id = 'table-deposit') refunded FROM bookings WHERE id = ?").bind(table).first(), { party_size: 1, refunded: 0 })
 } finally { await runtime.dispose() }
})

test('a redirect that Stripe captures returns to the guest site and settles one booking, or refunds if its seat is gone', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  const claim = await confirmable(db, 'redirect', inMinutes(15))
  const statuses = { redirect: 'requires_confirmation', taken: 'succeeded' }
  const origin = 'http://payments.localhost:3273'
  let returnUrl: string | null = null
  const calls = fakeStripe(t, (url, init) => {
   if (url.pathname === '/v1/payment_intents/pi_redirect/confirm') {
    returnUrl = new URLSearchParams(String(init?.body)).get('return_url')
    statuses.redirect = 'requires_action'
   }
   return null
  }, statuses)
  const app = new H3()
  app.use(event => {
   event.context.organizationId = ORG
   event.context.tenantType = 'tenant'
   event.context.tenantHost = 'payments.localhost'
  })
  app.post('/api/public/payments/:payment_id/confirm', paymentConfirmRoute)
  app.get('/api/public/booking-requests/:conversation_id', bookingReceiptRoute)
  const request = (path: string, init?: RequestInit) => app.request(Object.assign(new Request(origin + path, init), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
  const confirmed = await request('/api/public/payments/redirect/confirm', {
   method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ claim, payment_method_id: 'pm_proof', total: 10000 }),
  })
  assert.equal(confirmed.status, 200)
  assert.equal((await confirmed.json() as { requires_action: boolean }).requires_action, true)
  assert.equal(returnUrl, `${origin}/pay/redirect?claim=${claim}`)
  assert.equal((await requirePayment(db, ORG, 'redirect')).subject_id, null)

  // Stripe sends the guest back before the success webhook arrives.
  statuses.redirect = 'succeeded'
  const trace = new H3Event(new Request(origin + '/api/public/payments/redirect/return'))
  const requestDb = instrumentD1(trace, db.withSession('first-primary'), db)
  const returnPayment = (client: typeof requestDb) => completePaymentReturn(client, { ...env, DB: client }, ORG, 'redirect', claim,
   async () => 'guest', undefined, async () => ({ locale: 'en', source: true }), async () => 'guest')
  const receipt = await returnPayment(requestDb)
  assert.equal(receipt.state, 'paid')
  if (receipt.state !== 'paid' || receipt.kind !== 'booking') throw new Error('Expected a booking receipt')
  assert.equal(receipt.booking?.status, 'confirmed')
  assert.deepEqual(receipt.booking?.paid, { amount: 10000, captured_amount: 10000, refunded_amount: 0, refunding_amount: 0, currency: 'USD' })
  const { batchRoundTrips, singleStatementRoundTrips } = getRequestDataMetrics(trace)
  // This provider session reads the attorney's availability and its older purchase reads two attribution rows.
  assert.deepEqual({ batchRoundTrips, singleStatementRoundTrips }, { batchRoundTrips: 1, singleStatementRoundTrips: 4 })
  const response = await request('/api/public/booking-requests/' + receipt.conversation_id, { headers: { authorization: `Bearer ${receipt.cancellation_token}` } })
  assert.equal(response.status, 200)
  const { booking } = await response.json() as { booking: { status: string } }
  assert.equal(booking.status, 'confirmed')
  const stripe = getStripe(env)
  const deliver = (id: string, event = `evt_${id}`) => processPaymentEvent(db, stripe, { id: event, type: 'payment_intent.succeeded', account: 'acct_seller', livemode: false,
   data: { object: { id: `pi_${id}`, metadata: { krabiclaw_payment_id: id } } } } as unknown as Stripe.Event, env)
  await deliver('redirect')
  assert.deepEqual(await returnPayment(db), receipt)
  const booked = await requirePayment(db, ORG, 'redirect')
  assert.ok(booked.subject_id)
  assert.equal(booked.captured_amount, 10000)
  assert.equal(booked.claimed_user_id, 'guest')

  const capture = events.take('payment.captured')
  assert.ok(capture, 'a settled redirect queues the captured payment')
  for (const delivery of ['first', 'redelivery']) {
   const trace = new H3Event(new Request(origin + '/queue/payment-captured'))
   const deliveryEnv = { ...env, DB: instrumentD1(trace, db, db) }
   await events.deliver(deliveryEnv, capture)
   assert.equal(await db.prepare("SELECT count(*) FROM messages WHERE conversation_id=? AND event_name='payment.payment_captured'")
    .bind(receipt.conversation_id).first('count(*)'), 1)
   const { batchRoundTrips, singleStatementRoundTrips, statementCount, rowsRead, rowsWritten } = getRequestDataMetrics(trace)
   t.diagnostic(JSON.stringify({ delivery, batchRoundTrips, singleStatementRoundTrips, statementCount, rowsRead, rowsWritten }))
  }

  await confirmable(db, 'taken', inMinutes(15))
  await deliver('taken')
  await deliver('taken', 'evt_taken_repeat')
  const refunded = await requirePayment(db, ORG, 'taken')
  assert.deepEqual([refunded.subject_id, refunded.captured_amount, refunded.refunded_amount], [null, 10000, 10000])
  assert.equal((await holdOf(db, 'taken'))?.status, 'released')
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 1)
  assert.deepEqual([calls.capture, calls.cancel, calls.refund], [[], [], ['pi_taken']])
 } finally { await runtime.dispose() }
})

test('the checkout return reuses a booking the webhook saved while Stripe was responding', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  const claim = await confirmable(db, 'webhook-wins', inMinutes(15))
  const host = 'payments.localhost'
  const language = { locale: 'en', source: true }
  const plan = await preparePaymentReturn({ query: '?', params: [ORG] }, 'webhook-wins', claim)
  const row = await db.prepare(plan.query).bind(...plan.params).first()
  const sealed = await sealPaymentReturnDocument(env.BETTER_AUTH_SECRET, host, claim, row, language)
  assert.ok(sealed)
  assert.equal(await openPaymentReturnDocument(env.BETTER_AUTH_SECRET, 'other.localhost', 'webhook-wins', claim, sealed), null)
  const document = await openPaymentReturnDocument(env.BETTER_AUTH_SECRET, host, 'webhook-wins', claim, sealed)
  assert.ok(document)
  const tenant = { query: "SELECT id FROM organization WHERE subdomain=? AND status='active'", params: ['payments'] }
  const unauthorized = paymentReturnDocumentGuard({ ...tenant, params: ['blawby'] }, document)
  await assert.rejects(db.batch([db.prepare(unauthorized.query).bind(...unauthorized.params ?? [])]), /PAYMENT_RETURN_DOCUMENT_STALE/)
  const trace = new H3Event(new Request('http://payments.localhost/api/public/payments/webhook-wins/return'))
  const requestDb = instrumentD1(trace, db.withSession('first-primary'), db)
  let webhook: Promise<void> | undefined
  const calls = fakeStripe(t, async (url, init) => {
   if (!webhook && init?.method === 'GET' && url.pathname === '/v1/payment_intents/pi_webhook-wins') {
    webhook = processPaymentEvent(db, stripe, { id: 'evt_webhook_wins', type: 'payment_intent.succeeded', account: 'acct_seller',
     livemode: false, data: { object: { id: 'pi_webhook-wins', metadata: { blawby_payment_id: 'webhook-wins' } } } } as unknown as Stripe.Event, env)
    await webhook
   }
   return null
  }, { 'webhook-wins': 'succeeded' })
  const stripe = getStripe(env)
  const receipt = await completePaymentReturn(requestDb, { ...env, DB: requestDb }, ORG, 'webhook-wins', claim,
   async () => 'guest', undefined, async () => language, async () => 'guest',
   { ...document, userId: 'guest', guard: paymentReturnDocumentGuard(tenant, document) })
  assert.ok(webhook)
  await webhook
  assert.equal(receipt.state, 'paid')
  if (receipt.state !== 'paid' || receipt.kind !== 'booking') throw new Error('Expected a booking receipt')
  assert.equal(receipt.booking?.status, 'confirmed')
  assert.deepEqual(receipt.booking?.paid, { amount: 10000, captured_amount: 10000, refunded_amount: 0, refunding_amount: 0, currency: 'USD' })
  const result = await db.prepare(`SELECT b.status,p.captured_amount,p.claimed_user_id FROM bookings b
    JOIN conversations c ON c.booking_id=b.id AND c.organization_id=b.organization_id
    JOIN payments p ON p.subject_id=b.id AND p.organization_id=b.organization_id WHERE c.id=?`).bind(receipt.conversation_id).first()
  assert.deepEqual(result, { status: 'confirmed', captured_amount: 10000, claimed_user_id: 'guest' })
  assert.equal((await holdOf(db, 'webhook-wins'))?.status, 'converted')
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 1)
  assert.deepEqual(calls.refund, [])
  assert.ok(events.take('payment.captured'))
  assert.equal(events.take('payment.captured'), undefined)
  const { batchRoundTrips, singleStatementRoundTrips } = getRequestDataMetrics(trace)
  // This fixture reads the provider and legacy attribution while preparing the guarded batch.
  assert.deepEqual({ batchRoundTrips, singleStatementRoundTrips }, { batchRoundTrips: 1, singleStatementRoundTrips: 3 })
 } finally { await runtime.dispose() }
})

test('an authorization that lost its capacity is cancelled and never charged; capture failures are settled against the booking that exists', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  const statuses: Record<string, string> = { taken: 'requires_capture' }
  const calls = fakeStripe(t, (url) => {
   if (url.pathname === '/v1/payment_intents/pi_voided/capture') return Response.json({ error: { type: 'api_error', message: 'Stripe could not capture' } }, { status: 500, headers: { 'stripe-should-retry': 'false' } })
   return null
  }, statuses)
  const stripe = getStripe(env)
  const deliver = (id: string, event = `evt_${id}`) => processPaymentEvent(db, stripe, { id: event, type: 'payment_intent.amount_capturable_updated', account: 'acct_seller', livemode: false, data: { object: { id: `pi_${id}`, metadata: { blawby_payment_id: id } } } } as unknown as Stripe.Event, env)
  const bookingsOf = (id: string) => db.prepare('SELECT count(*) n FROM bookings b JOIN payment_checkout_holds h ON h.converted_booking_id=b.id WHERE h.payment_id=?').bind(id).first('n')

  // Someone booked the last seat while this purchase was authorizing.
  const claim = await confirmable(db, 'taken', inMinutes(30))
  const seat = await claimSessionCapacity(db, { websiteSource: null, policyJson: OPEN_TERMS_JSON, env, organizationId: ORG, productId: 'product', sessionId: 'session', productVariantId: 'variant', partySize: 1 })
  await deliver('taken')
  assert.deepEqual([calls.cancel, calls.capture, calls.refund], [['taken'], [], []])
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings WHERE id<>?').bind(seat.bookingId).first('n'), 0)
  assert.equal(await db.prepare("SELECT count(*) n FROM payment_refunds WHERE payment_id='taken'").first('n'), 0)
  const uncharged = await requirePayment(db, ORG, 'taken')
  assert.deepEqual([uncharged.captured_amount, uncharged.subject_id], [0, null])
  assert.equal((await requireClaimedPayment(db, env, ORG, 'taken', claim)).state, 'taken')
  await deliver('taken', 'evt_taken_again')
  assert.deepEqual([calls.cancel, calls.capture, calls.refund], [['taken'], [], []])

  await db.prepare("UPDATE product_sessions SET capacity=9 WHERE id='session'").run()

  // Stripe cancelled an authorization a booking was committed on: nothing was paid, and the business is told.
  await confirmable(db, 'voided', inMinutes(30))
  statuses.voided = 'requires_capture'
  await assert.rejects(() => deliver('voided'))
  assert.equal(await bookingsOf('voided'), 1)
  statuses.voided = 'canceled'
  await processPaymentEvent(db, stripe, { id: 'evt_voided_canceled', type: 'payment_intent.canceled', account: 'acct_seller', livemode: false, data: { object: { id: 'pi_voided', metadata: { blawby_payment_id: 'voided' } } } } as unknown as Stripe.Event, env)
  await events.runNext(env, 'payment.financial')
  assert.equal(await db.prepare("SELECT count(*) n FROM messages WHERE conversation_id='request-voided' AND event_name='payment.payment_failed'").first('n'), 1)
  assert.equal(await bookingsOf('voided'), 1)
  assert.equal(await db.prepare("SELECT b.status FROM payments p JOIN bookings b ON b.id=p.subject_id WHERE p.id='voided'").first('status'), 'cancelled')
 } finally { await runtime.dispose() }
})

test('a bank debit that loses its seat is cancelled, and a clearing retry records payment against one booking', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = stripeEnv(bootEnv)
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  const statuses: Record<string, string> = { taken: 'processing', retried: 'processing' }
  let failNextRead = false
  const calls = fakeStripe(t, (url, init) => {
   const id = url.pathname.match(/^\/v1\/payment_intents\/pi_(taken|retried)$/u)?.[1]
   if (!id || init?.method !== 'GET') return null
   if (id === 'retried' && failNextRead) {
    failNextRead = false
    return Response.json({ error: { type: 'api_error', message: 'Stripe could not answer' } }, { status: 500, headers: { 'stripe-should-retry': 'false' } })
   }
   if (statuses[id] !== 'processing') return null
   return Response.json({ id: `pi_${id}`, object: 'payment_intent', livemode: false, currency: 'usd', amount: 10000,
    status: 'processing', payment_method: { id: 'pm_proof', type: 'us_bank_account' }, metadata: { blawby_payment_id: id } })
  }, statuses)
  const stripe = getStripe(env)
  const deliver = (id: string, event: string, type: string) => processPaymentEvent(db, stripe, { id: event, type, account: 'acct_seller', livemode: false,
   data: { object: { id: `pi_${id}`, metadata: { blawby_payment_id: id } } } } as unknown as Stripe.Event, env)

  await confirmable(db, 'taken', inMinutes(30))
  const seat = await claimSessionCapacity(db, { websiteSource: null, policyJson: OPEN_TERMS_JSON, env, organizationId: ORG, productId: 'product', sessionId: 'session', productVariantId: 'variant', partySize: 1 })
  await deliver('taken', 'evt_taken', 'payment_intent.processing')
  assert.deepEqual([calls.cancel, calls.capture, calls.refund], [['taken'], [], []])
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings WHERE id<>?').bind(seat.bookingId).first('n'), 0)
  assert.equal((await holdOf(db, 'taken'))?.status, 'released')
  assert.equal((await requirePayment(db, ORG, 'taken')).captured_amount, 0)
  await db.prepare('DELETE FROM bookings WHERE id=?').bind(seat.bookingId).run()
  await deliver('taken', 'evt_taken_again', 'payment_intent.processing')
  assert.deepEqual(calls.cancel, ['taken'])
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 0)

  await confirmable(db, 'retried', inMinutes(30))
  await deliver('retried', 'evt_retried_processing', 'payment_intent.processing')
  const started = await requirePayment(db, ORG, 'retried')
  assert.ok(started.subject_id)
  // A redelivered processing webhook books nothing more.
  await deliver('retried', 'evt_retried_processing_again', 'payment_intent.processing')
  assert.equal((await requirePayment(db, ORG, 'retried')).subject_id, started.subject_id)
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 1)
  assert.equal(started.captured_amount, 0)
  statuses.retried = 'succeeded'
  failNextRead = true
  const cleared = () => deliver('retried', 'evt_retried_cleared', 'payment_intent.succeeded')
  await assert.rejects(cleared, /Stripe could not answer/u)
  assert.equal((await requirePayment(db, ORG, 'retried')).captured_amount, 0)
  await cleared()
  await cleared()
  const settled = await requirePayment(db, ORG, 'retried')
  assert.equal(settled.subject_id, started.subject_id)
  assert.equal(settled.captured_amount, 10000)
  assert.equal(await db.prepare('SELECT count(*) n FROM bookings').first('n'), 1)
  assert.deepEqual(calls.refund, [])
 } finally { await runtime.dispose() }
})

test('native Google unlink and full-user deletion require canonical Ads disconnect before credentials are removed', { timeout: 120_000 }, async t => {
 t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T12:00:00.000Z') })
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-native-unlink-proof-secret-long-enough', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_native_unlink_boundary', EMAIL_DELIVERY_MODE: 'log_only', ZARAZ_ANALYTICS: 'absent' }
  await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('unlink-owner',?,'verified','owner'),('remaining-owner',?,'other','owner')").bind(ORG, ORG).run()
  await db.prepare("INSERT INTO organization(id,name,slug,subdomain,settings_json,theme_id,default_currency,status,onboarding_status,url_structure,vertical,updated_at,timezone) VALUES('second-ads-org','Second Ads','second-ads','second-ads','{}','theme','USD','active','complete','flat','experience',?,'America/New_York')").bind(NOW).run()
  await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('second-admin','second-ads-org','verified','admin'),('second-owner','second-ads-org','other','owner')").run()
  await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES('unlink-credential','verified','credential','verified',?)").bind(await hashPassword('ManagedUnlinkProof123!')).run()
  await db.prepare("INSERT INTO account(id,accountId,providerId,userId) VALUES('unlink-google','google-unlink','google','verified'),('remaining-google','google-delete-many','google','verified')").run()
  await storeIntegration(db, ORG, 'google_ads', { account_id: 'unlink-google', target_id: '1234567890', target_name: 'First Ads' }, { revision: null })
  await storeIntegration(db, 'second-ads-org', 'google_ads', { account_id: 'unlink-google', target_id: '2222222222', target_name: 'Second Ads' }, { revision: null })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Native Ads unlink prerequisites must not call a provider') })
  const auth = createAuth(env)
  const login = await auth.api.signInEmail({ body: { email: 'verified@example.com', password: 'ManagedUnlinkProof123!' }, asResponse: true })
  assert.equal(login.status, 200)
  const headers = new Headers({ cookie: login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), origin: 'https://proof.example' })
  const unlink = () => auth.api.unlinkAccount({ body: { accountId: 'unlink-google' }, headers, asResponse: true })
  const removeUser = () => auth.api.deleteUser({ body: { password: 'ManagedUnlinkProof123!' }, headers, asResponse: true })
  const unlinkRefused = await unlink()
  assert.equal(unlinkRefused.status, 409)
  assert.match((await unlinkRefused.json() as { message: string }).message, /Disconnect Google Ads in each business/u)
  const userRefused = await removeUser()
  assert.equal(userRefused.status, 409)
  assert.match((await userRefused.json() as { message: string }).message, /Disconnect Google Ads in each business/u)
  await assert.rejects(() => auth.$context.then(context => context.internalAdapter.deleteAccounts('verified')), /Disconnect Google Ads in each business/u)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM user WHERE id='verified'").first('n'), 1)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM account WHERE userId='verified'").first('n'), 3)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM session WHERE userId='verified'").first('n'), 1)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM organization_integrations WHERE account_id='unlink-google'").first('n'), 2)
  const session = await auth.api.getSession({ headers, query: { disableCookieCache: true }, asResponse: true })
  assert.equal(session.status, 200)
  assert.equal((await session.json() as { user: { id: string } }).user.id, 'verified')
  const accountsBefore = await auth.api.listUserAccounts({ headers, asResponse: true })
  assert.equal(accountsBefore.status, 200)
  assert.equal((await accountsBefore.json() as unknown[]).length, 3)

  assert.deepEqual(await releaseIntegration(env, ORG, 'google-ads'), { product: 'google-ads', released: true })
  assert.equal((await unlink()).status, 409, 'a selection in another business still needs its own canonical disconnect')
  assert.equal((await readIntegration(db, 'second-ads-org', 'google_ads'))?.account_id, 'unlink-google')
  assert.deepEqual(await releaseIntegration(env, 'second-ads-org', 'google-ads'), { product: 'google-ads', released: true })
  const removedAccount = await unlink()
  assert.equal(removedAccount.status, 200)
  assert.deepEqual(await removedAccount.json(), { status: true })
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM account WHERE id='unlink-google'").first('n'), 0)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM organization_integrations WHERE provider='google_ads'").first('n'), 0)
  const accountsAfter = await auth.api.listUserAccounts({ headers, asResponse: true })
  assert.equal(accountsAfter.status, 200)
  assert.equal((await accountsAfter.json() as unknown[]).length, 2)

  const removedUser = await removeUser()
  assert.equal(removedUser.status, 200)
  assert.deepEqual(await removedUser.json(), { success: true, message: 'User deleted' })
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM user WHERE id='verified'").first('n'), 0)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM account WHERE userId='verified'").first('n'), 0)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM session WHERE userId='verified'").first('n'), 0)
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM organization_integrations WHERE provider='google_ads'").first('n'), 0)
  const endedSession = await auth.api.getSession({ headers, query: { disableCookieCache: true }, asResponse: true })
  assert.equal(endedSession.status, 200)
  assert.equal(await endedSession.json(), null)
 } finally { await runtime.dispose() }
})

test('payout failures email owners and admins while successful payouts require a saved email preference', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const env = resendEnv(stripeEnv(bootEnv))
  await db.prepare("INSERT INTO stripe_connected_accounts(id,organization_id,stripe_account_id,livemode,country,status,created_at,updated_at) VALUES('connected',?,'acct_seller',0,'US','ready',?,?)").bind(ORG, NOW, NOW).run()
  await ownersAndAdmins(db)
  await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('owner', 'organization_and_billing', 1, 0, 0)").run()
  await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) SELECT userId, 'organization_and_billing', 0, 0, 0 FROM member WHERE organizationId = ? AND role = 'admin'").bind(ORG).run()
  const emails = resendOutbox(t)
  fakeStripe(t, (url) => {
   const payout = /^\/v1\/payouts\/po_(paid|failed)$/u.exec(url.pathname)?.[1]
   return payout ? Response.json({ id: `po_${payout}`, object: 'payout', livemode: false, amount: 25000, currency: 'usd', status: payout, arrival_date: 1_791_209_600 }) : null
  }, {})
  const stripe = getStripe(env)
  const deliver = (status: 'paid' | 'failed') => processPaymentEvent(db, stripe, { id: `evt_payout_${status}`, type: `payout.${status}`, account: 'acct_seller', livemode: false, data: { object: { id: `po_${status}`, object: 'payout' } } } as unknown as Stripe.Event, env)

  await deliver('paid')
  await deliver('failed')
  // Stripe delivers an event again; nobody is emailed twice.
  await deliver('paid')
  const mail = sentMail(emails)
  assert.deepEqual(mail.map(sent => [sent.subject, String(sent.to)]).sort(), [
   ['Your $250.00 USD payout for Payments failed', 'admin@mail-fixture.blawby.com'], ['Your $250.00 USD payout for Payments failed', 'owner@mail-fixture.blawby.com'],
   ['Your $250.00 USD payout for Payments is on the way - arrives Oct 5, 2026', 'owner@mail-fixture.blawby.com'],
  ])
  for (const sent of mail) {
   assert.match(sent.html, /\$250\.00 USD/u)
   assert.match(sent.html, /href="https:\/\/proof\.example\/dashboard\/payments\/payments\/payout-method"/u)
  }
  assert.match(mail.find(sent => sent.subject === 'Your $250.00 USD payout for Payments is on the way - arrives Oct 5, 2026')!.html, /Oct 5, 2026/u)
  assert.match(mail.find(sent => sent.subject === 'Your $250.00 USD payout for Payments failed')!.html, /Review your payout details in Stripe\./u)
  // Each send is recorded as sent by Resend, to the person it went to.
  const receipts = (await db.prepare("SELECT provider, status, json_extract(email_json, '$.message.subject') subject, json_extract(email_json, '$.message.to') recipient FROM guest_thread_deliveries WHERE channel = 'email' ORDER BY subject, recipient").all()).results
  assert.deepEqual(receipts, [
   { provider: 'resend', status: 'sent', subject: 'Your $250.00 USD payout for Payments failed', recipient: 'admin@mail-fixture.blawby.com' },
   { provider: 'resend', status: 'sent', subject: 'Your $250.00 USD payout for Payments failed', recipient: 'owner@mail-fixture.blawby.com' },
   { provider: 'resend', status: 'sent', subject: 'Your $250.00 USD payout for Payments is on the way - arrives Oct 5, 2026', recipient: 'owner@mail-fixture.blawby.com' },
  ])
 } finally { await runtime.dispose() }
})

test('Apple account deletion uses the owned web or native grant, and absence never blocks deletion or bypasses preconditions', { timeout: 120_000 }, async t => {
 const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
 const encoded = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
 const privateKey = `-----BEGIN PRIVATE KEY-----\n${encoded}\n-----END PRIVATE KEY-----`
 const scenarios = ['absent', 'web', 'refresh', 'refresh-failed', 'revoke-failed', 'native', 'wrong-apple', 'wrong-password', 'stale', 'sole-owner', 'malformed'] as const
 for (const scenario of scenarios) {
  const { db, runtime, env: bootEnv } = await boot()
  try {
   const env = { ...bootEnv, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-apple-delete-proof-secret-long-enough', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
    STRIPE_SECRET_KEY: 'sk_test_local_apple_deletion_boundary', APPLE_APP_BUNDLE_ID: 'com.krabiclaw.app', APPLE_SERVICES_ID: 'com.krabiclaw.web', APPLE_TEAM_ID: 'LOCALTEAM', APPLE_KEY_ID: 'LOCALKEY', APPLE_PRIVATE_KEY: privateKey,
    EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' }
   const password = 'AppleDeleteProof123!'
   await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES('apple-delete-credential','verified','credential','verified',?)").bind(await hashPassword(password)).run()
   // The linked provider record is disposable fixture data; authentication is a
   // normal SDK credential sign-in, never an inserted session or bearer token.
   const stored = ['web', 'refresh', 'refresh-failed', 'revoke-failed'].includes(scenario)
   const access = stored ? await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET, data: 'local-web-access' }) : scenario === 'malformed' ? '' : null
   const refresh = stored ? await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET, data: 'local-web-refresh' }) : null
   await db.prepare("INSERT INTO account(id,accountId,providerId,userId,accessToken,refreshToken,accessTokenExpiresAt) VALUES('apple-delete-linked','apple-subject','apple','verified',?,?,?)")
    .bind(access, refresh, stored ? Math.floor((Date.now() + (scenario.startsWith('refresh') ? -60_000 : 300_000)) / 1000) : null).run()
   if (scenario === 'sole-owner') await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('apple-only-owner',?,'verified','owner')").bind(ORG).run()
   if (scenario === 'stale') t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
   const calls: string[] = []
   const network = t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : String(request))
    assert.equal(url.origin, 'https://appleid.apple.com')
    const body = new URLSearchParams(String(init?.body))
    const clientId = scenario === 'native' || scenario === 'wrong-apple' ? env.APPLE_APP_BUNDLE_ID : env.APPLE_SERVICES_ID
    assert.equal(body.get('client_id'), clientId)
    const claims = JSON.parse(Buffer.from(body.get('client_secret')!.split('.')[1]!, 'base64url').toString())
    assert.equal(claims.sub, clientId)
    calls.push(url.pathname)
    if (url.pathname === '/auth/token') {
     if (scenario.startsWith('refresh')) {
      assert.equal(body.get('grant_type'), 'refresh_token')
      assert.equal(body.get('refresh_token'), 'local-web-refresh')
      if (scenario === 'refresh-failed') throw new Error('Local Apple provider is unreachable')
      return Response.json({ access_token: 'local-refreshed-access', expires_in: 300, token_type: 'Bearer' })
     }
     assert.equal(body.get('grant_type'), 'authorization_code')
     assert.equal(body.get('code'), 'local-native-code')
     const subject = scenario === 'wrong-apple' ? 'another-apple-subject' : 'apple-subject'
     return Response.json({ refresh_token: 'local-native-refresh', id_token: `local.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.local` })
    }
    assert.equal(url.pathname, '/auth/revoke')
    assert.equal(body.get('token_type_hint'), scenario === 'native' ? 'refresh_token' : 'access_token')
    assert.equal(body.get('token'), scenario === 'native' ? 'local-native-refresh' : scenario === 'refresh' ? 'local-refreshed-access' : 'local-web-access')
    return scenario === 'revoke-failed' ? new Response('Local refusal', { status: 503 }) : new Response(null, { status: 200 })
   })
   try {
    const auth = createAuth(env)
    const login = await auth.api.signInEmail({ body: { email: 'verified@example.com', password }, asResponse: true })
    assert.equal(login.status, 200)
    const token = login.headers.get('set-auth-token')
    assert(token)
    const headers = new Headers({ authorization: `Bearer ${token}` })
    if (scenario === 'native' || scenario === 'wrong-apple') headers.set('x-apple-authorization-code', 'local-native-code')
    if (scenario === 'stale') t.mock.timers.setTime(Date.now() + 25 * 60 * 60 * 1000)
    const body = scenario === 'absent' || scenario === 'stale' ? {} : { password: scenario === 'wrong-password' ? 'IncorrectPassword' : password }
    headers.set('content-type', 'application/json')
    const result = await auth.handler(new Request('https://proof.example/api/auth/delete-user', { method: 'POST', headers, body: JSON.stringify(body) }))
    const success = ['absent', 'web', 'refresh', 'native'].includes(scenario)
    assert.equal(result.status, success ? 200 : scenario === 'wrong-apple' ? 403 : scenario === 'revoke-failed' ? 502 : 400, await result.clone().text())
    if (success) assert.deepEqual(await result.json(), { success: true, message: 'User deleted' })
    assert.equal(await db.prepare("SELECT count(*) FROM user WHERE id='verified'").first('count(*)'), success ? 0 : 1)
    assert.equal(await db.prepare("SELECT count(*) FROM session WHERE userId='verified'").first('count(*)'), success ? 0 : 1)
    assert.equal(await db.prepare("SELECT count(*) FROM account WHERE userId='verified'").first('count(*)'), success ? 0 : 2)
    if (['absent', 'wrong-password', 'stale', 'sole-owner', 'malformed'].includes(scenario)) assert.deepEqual(calls, [])
    if (scenario === 'web') assert.deepEqual(calls, ['/auth/revoke'])
    if (scenario === 'refresh' || scenario === 'native') assert.deepEqual(calls, ['/auth/token', '/auth/revoke'])
    if (scenario === 'refresh-failed' || scenario === 'wrong-apple') assert.deepEqual(calls, ['/auth/token'])
   } finally { network.mock.restore(); if (scenario === 'stale') t.mock.timers.reset() }
  } finally { await runtime.dispose() }
 }
})

test('Better Auth trusts the Expo app scheme and only billing and connection callbacks from the Swift app scheme', async t => {
 const { runtime, env } = await boot()
 try {
  const fetchNetwork = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(request instanceof Request ? request.url : String(request))
   return (url.hostname === 'api.stripe.com' && publishedCatalogResponse(url)) || fetchNetwork(request, init)
  })
  const auth = await createAuth(stripeEnv(env)).$context
  // The Expo client sends `blawby://` as its origin, so the scheme is trusted as Better Auth's Expo setup documents.
  assert.equal(auth.isTrustedOrigin('blawby://'), true)
  assert.equal(auth.isTrustedOrigin('blawby:///'), true)
  assert.equal(auth.isTrustedOrigin('krabiclaw://billing/success'), true)
  assert.equal(auth.isTrustedOrigin('krabiclaw://connections/google-calendar'), true)
  assert.equal(auth.isTrustedOrigin('krabiclaw://invitation?id=example'), false)
  assert.equal(auth.isTrustedOrigin('krabiclaw://billing.example/success'), false)
  assert.equal(auth.isTrustedOrigin('example://'), false)
  assert.equal(auth.isTrustedOrigin('https://appleid.apple.com'), true)
 } finally { await runtime.dispose() }
})

test('the Stripe renewal closes the old meter before delivering usage held for its replacement', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const secret = 'whsec_meter_renewal'
  const env = { ...stripeEnv(bootEnv), STRIPE_WEBHOOK_SECRET: secret, STRIPE_BILLING_METER_MIGRATION: 'true' } as CloudflareEnv
  const renewal = Math.floor(Date.now() / 1000) - 120
  const period = { current_period_start: renewal, current_period_end: renewal + 31 * 86400 }
  const metadata: Record<string, string> = { blawby_meter_renewal: String(renewal) }
  const contract = {
   id: 'sub_meter_renewal', customer: 'cus_operating', status: 'active', schedule: null, pending_update: null, cancel_at_period_end: false, cancel_at: null,
   billing_mode: { type: 'flexible' }, metadata,
   items: { has_more: false, data: [
    { id: 'si_base', ...period, price: { id: 'price-base', product: { metadata: { plan_id: 'business' } } } },
    { id: 'si_ads', ...period, price: { id: 'price-ad_spend', tax_behavior: 'unspecified', product: { metadata: { product_family: 'ad_spend' } } } },
    { id: 'si_addon', ...period, price: { id: 'price-addon', product: { metadata: {} } } },
   ] },
  }
  await db.prepare("INSERT INTO subscription(id,plan,referenceId,stripeCustomerId,stripeSubscriptionId,status,seats) VALUES('sub-row','business',?,'cus_operating','sub_meter_renewal','active',1)").bind(ORG).run()
  const usage = { organizationId: ORG, kind: 'ad_spend', currency: 'USD', amount: 125, sourceId: 'ads:renewing', occurredAt: NOW } as const
  const realFetch = globalThis.fetch
  const reported: string[] = []
  let changes = 0
  t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(request instanceof Request ? request.url : String(request))
   if (url.hostname !== 'api.stripe.com') return realFetch(request, init)
   const catalog = publishedCatalogResponse(url, 'legacy')
   if (catalog) {
    const list = await catalog.json() as { data: Array<{ id: string; event_name?: string; recurring?: { meter: string } }> }
    const additional = url.pathname === '/v1/prices'
     ? list.data.map(price => ({ ...price, id: `replacement-${price.id}`, tax_behavior: 'unspecified', recurring: { ...price.recurring, meter: `replacement-${price.recurring!.meter}` } }))
     : url.pathname === '/v1/billing/meters'
      ? list.data.map(meter => ({ ...meter, id: `replacement-${meter.id}`, event_name: meter.event_name!.replace('krabiclaw_', 'blawby_') }))
      : []
    const entries = url.pathname === '/v1/products'
    ? list.data.map(product => ({ ...product, metadata: { product_family: product.id.slice(5), monthly_price_id: `replacement-price-${product.id.slice(5)}` } }))
    : list.data
   return Response.json({ ...list, data: [...entries, ...additional] })
   }
   if (url.pathname === '/v1/subscriptions/sub_meter_renewal') {
    if (init?.method === 'POST') {
     const form = new URLSearchParams(String(init.body))
     assert.deepEqual(Object.fromEntries(form), {
      'items[0][id]': 'si_ads', 'items[0][price]': 'replacement-price-ad_spend',
      billing_cycle_anchor: 'unchanged', proration_behavior: 'none', 'metadata[blawby_meter_renewed]': String(renewal),
     })
     contract.items.data[1]!.price.id = 'replacement-price-ad_spend'
     metadata.blawby_meter_renewed = String(renewal)
     changes++
    }
    return Response.json(contract)
   }
   if (url.pathname === '/v1/billing/meter_events') {
    const form = new URLSearchParams(String(init?.body))
    const name = form.get('event_name')!
    const identifier = form.get('identifier')!
    assert.equal(form.get('payload[value]'), '125')
    assert.equal(identifier, new Headers(init?.headers).get('idempotency-key'))
    if (name.startsWith('blawby_')) assert.equal(changes, 1)
    reported.push(name)
    return Response.json({ object: 'billing.meter_event', event_name: name, identifier, timestamp: renewal, payload: {} })
   }
   throw new Error(`Unexpected Stripe request ${init?.method} ${url.pathname}`)
  })

  await assert.rejects(() => recordPaymentUsage(db, env, usage), /not yet activated the replacement meter/)
  assert.equal(await db.prepare('SELECT quantity FROM usage_events WHERE idempotency_key=?').bind(usage.sourceId).first(), null)
  const payload = JSON.stringify({ id: 'evt_meter_invoice', object: 'event', type: 'invoice.finalized', data: { object: {
   id: 'in_renewed', customer: 'cus_operating', billing_reason: 'subscription_cycle', period_end: renewal,
   parent: { subscription_details: { subscription: contract.id, metadata: { ...metadata } } },
  } } })
  const signer = new Stripe('sk_test_signer')
  const signature = await signer.webhooks.generateTestHeaderStringAsync({ payload, secret })
  for (let attempt = 0; attempt < 2; attempt++) {
   const response = await createAuth(env).handler(new Request('https://proof.example/api/auth/stripe/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body: payload,
   }))
   assert.equal(response.status, 200, await response.text())
  }
  await recordPaymentUsage(db, env, usage)
  assert.equal(await db.prepare('SELECT quantity FROM usage_events WHERE idempotency_key=?').bind(usage.sourceId).first('quantity'), 125)
  assert.deepEqual(reported, ['blawby_ad_spend'])
  assert.equal(changes, 1)

  delete metadata.blawby_meter_renewal
  delete metadata.blawby_meter_renewed
  await recordPaymentUsage(db, env, { ...usage, sourceId: 'ads:new-contract' })
  assert.deepEqual(reported, ['blawby_ad_spend', 'blawby_ad_spend'])
 } finally { await runtime.dispose() }
})

test('Better Auth Stripe tells the business its new plan, its change of plan and a plan that will not renew, once each', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv } = await boot()
 try {
  const secret = 'whsec_plan_proof'
  const env = { ...resendEnv(stripeEnv(bootEnv)), STRIPE_WEBHOOK_SECRET: secret } as CloudflareEnv
  await ownersAndAdmins(db)
  // Better Auth's upgrade wrote the subscription before Checkout opened.
  await db.prepare("INSERT INTO subscription(id,plan,referenceId,stripeCustomerId,status,seats) VALUES('sub-row','growth',?,'cus_operating','incomplete',1)").bind(ORG).run()
  const emails = resendOutbox(t)
  const period = { current_period_start: 1_790_000_000, current_period_end: 1_792_592_000 }
  const item = (plan: 'growth' | 'business') => ({ id: `si_${plan}`, object: 'subscription_item', quantity: 1, ...period,
   price: { id: `price_${plan}`, object: 'price', product: `prod_${plan}`, recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } })
  const subscription = (plan: 'growth' | 'business', fields: Record<string, unknown> = {}) => ({
   id: 'sub_plan', object: 'subscription', customer: 'cus_operating', status: 'active', metadata: { subscriptionId: 'sub-row', referenceId: ORG },
   items: { object: 'list', data: [item(plan)] }, cancel_at_period_end: false, cancel_at: null, canceled_at: null, ended_at: null, trial_start: null, trial_end: null, schedule: null, ...fields,
  })
  // Stripe's catalog: the two plans beside the published metered prices.
  const plans = (['growth', 'business'] as const).map(plan => ({
   product: { object: 'product', id: `prod_${plan}`, active: true, metadata: { plan_id: plan, monthly_price_id: `price_${plan}` } },
   price: { object: 'price', id: `price_${plan}`, product: `prod_${plan}`, active: true, currency: 'usd', type: 'recurring', billing_scheme: 'per_unit', unit_amount: plan === 'growth' ? 4900 : 14900, recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } },
  }))
  const trialing = subscription('growth', { status: 'trialing', trial_start: 1_790_000_000, trial_end: 1_791_209_600 })
  const realFetch = globalThis.fetch
  let refuseEndingOwnerEmail = true
  t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(request instanceof Request ? request.url : String(request))
   if (url.hostname === 'api.resend.com' && init?.method === 'POST') {
    const mail = JSON.parse(String(init.body)) as { subject: string; to: string[] }
    if (refuseEndingOwnerEmail && mail.subject === 'Plan ending: Business for Payments on Oct 21, 2026 · then Basic' && mail.to.includes('owner@mail-fixture.blawby.com')) {
     refuseEndingOwnerEmail = false
     return Response.json({ name: 'internal_server_error', message: 'Plan email temporarily unavailable' }, { status: 500 })
    }
   }
   if (url.hostname !== 'api.stripe.com') return realFetch(request, init)
   const catalog = publishedCatalogResponse(url)
   if (catalog) {
    const list = await catalog.json() as { data: unknown[] }
    const extra = url.pathname === '/v1/products' ? plans.map(plan => plan.product) : url.pathname === '/v1/prices' ? plans.map(plan => plan.price) : []
    return Response.json({ ...list, data: [...list.data, ...extra] })
   }
   if (url.pathname === '/v1/subscriptions/sub_plan') return Response.json(trialing)
   if (url.pathname === '/v1/customers/cus_operating') return Response.json({ id: 'cus_operating', object: 'customer', metadata: { organizationId: ORG } })
   if (url.pathname === '/v1/billing/meter_events') return Response.json({ object: 'billing.meter_event', event_name: 'krabiclaw_homes', identifier: crypto.randomUUID(), payload: {}, timestamp: 1, created: 1, livemode: false })
   throw new Error(`Unexpected Stripe request ${init?.method} ${url.pathname}`)
  })
  const auth = createAuth(env)
  const signer = new Stripe('sk_test_signer')
  const deliver = async (event: Record<string, unknown>, status = 200) => {
   const payload = JSON.stringify({ object: 'event', api_version: '2025-10-29.clover', created: 1_790_000_000, livemode: false, ...event })
   const response = await auth.handler(new Request('https://proof.example/api/auth/stripe/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': await signer.webhooks.generateTestHeaderStringAsync({ payload, secret }) }, body: payload,
   }))
   assert.equal(response.status, status)
  }
  const subjects = () => sentMail(emails).map(sent => [sent.subject, String(sent.to)]).sort()

  // Checkout completes with a free trial.
  await deliver({ id: 'evt_checkout_created', type: 'customer.subscription.created', data: { object: trialing } })
  assert.equal(emails.length, 0, 'the Checkout subscription has one start notice on completion')
  await deliver({ id: 'evt_checkout', type: 'checkout.session.completed', data: { object: { id: 'cs_plan', object: 'checkout.session', mode: 'subscription', subscription: 'sub_plan', client_reference_id: ORG, metadata: { subscriptionId: 'sub-row', referenceId: ORG } } } })
  assert.deepEqual(subjects(), [['Plan started: Growth for Payments · free trial ends Oct 5, 2026', 'admin@mail-fixture.blawby.com'], ['Plan started: Growth for Payments · free trial ends Oct 5, 2026', 'owner@mail-fixture.blawby.com']])
  const started = sentMail(emails)[0]!.html
  assert.match(started, /Payments is on Growth\./u)
  assert.match(started, /Free trial ends/u)
  assert.match(started, /Oct 5, 2026/u)
  assert.match(started, /href="https:\/\/proof\.example\/dashboard\/payments\/billing"/u)

  // The business moves to Business; Stripe redelivers that event, and nobody hears twice.
  const changed = { id: 'evt_changed', type: 'customer.subscription.updated', data: { object: subscription('business'), previous_attributes: { items: { object: 'list', data: [item('growth')] } } } }
  await deliver(changed)
  await deliver(changed)
  // A renewal changes the subscription without changing its plan.
  await deliver({ id: 'evt_renewed', type: 'customer.subscription.updated', data: { object: subscription('business'), previous_attributes: { latest_invoice: 'in_previous' } } })
  assert.equal(emails.length, 4)
  assert.deepEqual(subjects().filter(([subject]) => subject!.startsWith('Plan changed')), [['Plan changed: Growth → Business for Payments', 'admin@mail-fixture.blawby.com'], ['Plan changed: Growth → Business for Payments', 'owner@mail-fixture.blawby.com']])
  assert.match(sentMail(emails)[2]!.html, /Payments moved from Growth to Business\./u)

  // A trial set to end sends a notice too. Stripe retries only the failed delivery.
  const ending = { id: 'evt_ending', type: 'customer.subscription.updated', data: { object: subscription('business', { status: 'trialing', cancel_at_period_end: true, trial_start: period.current_period_start, trial_end: period.current_period_end }), previous_attributes: { cancel_at_period_end: false } } }
  await deliver(ending, 400)
  assert.deepEqual(await db.prepare("SELECT plan,status,cancelAtPeriodEnd FROM subscription WHERE id='sub-row'").first(), { plan: 'business', status: 'trialing', cancelAtPeriodEnd: 1 })
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM guest_thread_deliveries WHERE channel='email' AND status='failed' AND error LIKE '%Plan email temporarily unavailable%'").first('n'), 1)
  await deliver(ending)
  await deliver(ending)
  assert.equal(emails.length, 6)
  const notRenewing = sentMail(emails).slice(4)
  assert.deepEqual(notRenewing.map(sent => [sent.subject, String(sent.to)]).sort(), [['Plan ending: Business for Payments on Oct 21, 2026 · then Basic', 'admin@mail-fixture.blawby.com'], ['Plan ending: Business for Payments on Oct 21, 2026 · then Basic', 'owner@mail-fixture.blawby.com']])
  assert.match(notRenewing[0]!.html, /Business stays on until Oct 21, 2026\. After that, Payments is on Basic\./u)

  // Read back apart from the sends: Better Auth's subscription, and each email Resend accepted.
  assert.deepEqual(await db.prepare("SELECT plan, status, cancelAtPeriodEnd FROM subscription WHERE id='sub-row'").first(), { plan: 'business', status: 'trialing', cancelAtPeriodEnd: 1 })
  assert.deepEqual((await db.prepare("SELECT json_extract(email_json, '$.message.subject') subject, count(*) n FROM guest_thread_deliveries WHERE channel='email' AND provider='resend' AND status='sent' GROUP BY subject ORDER BY subject").all()).results, [
   { subject: 'Plan changed: Growth → Business for Payments', n: 2 }, { subject: 'Plan ending: Business for Payments on Oct 21, 2026 · then Basic', n: 2 }, { subject: 'Plan started: Growth for Payments · free trial ends Oct 5, 2026', n: 2 },
  ])

  // The plan ends: open screens are told once Better Auth's record and the homes are settled.
  const told: string[] = []
  const hubs = env.GUEST_INBOX_HUBS!
  env.GUEST_INBOX_HUBS = { idFromName: (name: string) => hubs.idFromName(name), get: () => ({ fetch: async (_url: string, sent: RequestInit) => {
   const { type, organization_id } = JSON.parse(String(sent.body)) as { type: string; organization_id: string }
   if (type === 'business.changed') told.push(`${organization_id}:${await db.prepare("SELECT status FROM subscription WHERE id='sub-row'").first('status')}`)
   return new Response(null, { status: 204 })
  } }) } as unknown as typeof hubs
  await deliver({ id: 'evt_deleted', type: 'customer.subscription.deleted', data: { object: subscription('business', { status: 'canceled', ended_at: period.current_period_end }) } })
  assert.ok(told.includes(`${ORG}:canceled`), told.join())
 } finally { await runtime.dispose() }
})

test('a cart becomes a paid order with its conversation, stock and ship task before capture, and an item that sold out meanwhile is cancelled, never charged', { timeout: 120_000 }, async t => {
 const { db, runtime, env: bootEnv, events } = await boot()
 try {
  const env = { ...stripeEnv(bootEnv), STRIPE_SECRET_KEY: 'sk_live_mock', STRIPE_TEST_SECRET_KEY: 'sk_test_local_boundary', STRIPE_TEST_PUBLISHABLE_KEY: 'pk_test_mock', STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION: 'pmc_parent' } as CloudflareEnv
  // The configured demo business takes real checkouts.
  await db.prepare("UPDATE organization SET subdomain='demo' WHERE id=?").bind(ORG).run()
  await db.prepare("INSERT INTO subscription(id,plan,referenceId,status,seats) VALUES('goods-plan','business',?,'active',1)").bind(ORG).run()
  const reserved = await reserveStripeConnectedAccount(db, { organizationId: ORG, livemode: false, feeMode: 'standard' })
  await projectStripeConnectedAccount(db, { reservationId: reserved.id, organizationId: ORG, stripeAccountId: 'acct_seller', country: 'TH', livemode: false, cardPaymentsStatus: 'active', cardPaymentsResolutions: [], requirements: [], stripeRefreshedAt: new Date().toISOString() })
  // A studio that ships to Laos: one set in Ruby reds on the shelf (sold only from stock), Celadon made to order.
  await db.batch([
   db.prepare("INSERT INTO business_locations(id,organization_id,slug,title,status,timezone,pickup_enabled) VALUES('studio',?,'studio','Studio','active','Asia/Bangkok',1)").bind(ORG),
   db.prepare(`INSERT INTO products(kind,id,organization_id,name,slug,options,processing_days,made_to_order_days,created_by,updated_by) VALUES('item','chess',?,'Chess set','chess-set',?,2,20,'host','host')`).bind(ORG, JSON.stringify([{ name: 'Colour', values: ['Ruby reds', 'Celadon'] }])),
   db.prepare("INSERT INTO product_publications(organization_id,product_id,published,created_by,updated_by) VALUES(?,'chess',1,'host','host')").bind(ORG),
   db.prepare("INSERT INTO product_locations(organization_id,product_id,location_id,active,published,created_by,updated_by) VALUES(?,'chess','studio',1,1,'host','host')").bind(ORG),
   db.prepare(`INSERT INTO product_variants(id,organization_id,product_id,name,option_values,weight_grams,inventory_tracked,inventory_policy,created_by,updated_by) VALUES('ruby',?,'chess','Ruby reds','["Ruby reds"]',4000,1,'deny','host','host')`).bind(ORG),
   db.prepare(`INSERT INTO product_variants(id,organization_id,product_id,name,option_values,weight_grams,inventory_tracked,inventory_policy,sort_order,created_by,updated_by) VALUES('celadon',?,'chess','Celadon','["Celadon"]',4000,1,'continue',1,'host','host')`).bind(ORG),
   db.prepare("INSERT INTO prices(id,organization_id,product_variant_id,currency,unit_amount,tax_behavior,created_by,updated_by) VALUES('ruby-price',?,'ruby','USD',6000,'exclusive','host','host')").bind(ORG),
   db.prepare("INSERT INTO prices(id,organization_id,product_variant_id,currency,unit_amount,tax_behavior,created_by,updated_by) VALUES('celadon-price',?,'celadon','USD',3000,'exclusive','host','host')").bind(ORG),
   db.prepare("INSERT INTO inventory_levels(organization_id,product_variant_id,location_id,available,updated_at,updated_by) VALUES(?,'ruby','studio',1,?,'host')").bind(ORG, NOW),
   db.prepare("INSERT INTO inventory_levels(organization_id,product_variant_id,location_id,available,updated_at,updated_by) VALUES(?,'celadon','studio',0,?,'host')").bind(ORG, NOW),
   db.prepare(`INSERT INTO shipping_zones(id,organization_id,location_id,name,countries,created_at,updated_at) VALUES('laos',?,'studio','Laos','["LA"]',?,?)`).bind(ORG, NOW, NOW),
   db.prepare("INSERT INTO shipping_rates(id,organization_id,shipping_zone_id,name,currency,amount,max_weight_grams,created_at,updated_at) VALUES('ems',?,'laos','EMS','USD',1000,10000,?,?)").bind(ORG, NOW, NOW),
   db.prepare("INSERT INTO shipping_rates(id,organization_id,shipping_zone_id,name,currency,amount,min_weight_grams,created_at,updated_at) VALUES('freight',?,'laos','Freight','USD',5000,10000,?,?)").bind(ORG, NOW, NOW),
  ])
  const statuses: Record<string, string> = {}
  const amounts: Record<string, number> = {}
  const declined = new Set<string>()
  const calls: string[] = []
  const membershipKeys: string[] = []
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (request: RequestInfo | URL, init?: RequestInit) => {
   const url = new URL(request instanceof Request ? request.url : String(request))
   if (url.origin !== 'https://api.stripe.com') return realFetch(request, init)
   if (url.pathname === '/v2/core/accounts/acct_seller') return Response.json({ id: 'acct_seller', livemode: false, dashboard: 'full', identity: { country: 'TH' }, defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } }, configuration: { merchant: { capabilities: { card_payments: { status: 'active', status_details: [] } } } }, requirements: { entries: [] } })
   if (url.pathname === '/v1/payment_method_configurations') return Response.json({ data: [{ id: 'pmc_child', parent: null, is_default: true, active: true }], has_more: false })
   if (url.pathname === '/v1/billing/meter_events') assert.fail('A Standard payment must not be reported to Stripe Billing')
   if (url.pathname === '/v1/refunds' && init?.method === 'GET') return Response.json({ object: 'list', data: [], has_more: false })
   const body = new URLSearchParams(String(init?.body ?? ''))
   if (url.pathname === '/v1/checkout/sessions' && init?.method === 'POST') {
    const key = new Headers(init.headers).get('idempotency-key')
    assert.ok(key)
    assert.equal(body.get('subscription_data[application_fee_percent]'), '1.4')
    membershipKeys.push(key)
    return Response.json({ object: 'checkout.session', livemode: false, url: `https://checkout.stripe.com/c/pay/cs_test_${new Set(membershipKeys).size}` })
   }
   if (url.pathname === '/v1/payment_intents' && init?.method === 'POST') {
    const id = body.get('metadata[blawby_payment_id]')!
    statuses[id] = 'requires_payment_method'
    amounts[id] = Number(body.get('amount'))
    assert.equal(Number(body.get('application_fee_amount')), Math.round(amounts[id]! * 0.014))
    calls.push(`create:${body.get('amount')}`)
    return Response.json({ id: `pi_${id}`, object: 'payment_intent', client_secret: `pi_${id}_secret`, livemode: false, amount: Number(body.get('amount')), currency: 'usd', status: 'requires_payment_method', metadata: { blawby_payment_id: id } })
   }
   if (url.pathname === '/v1/refunds' && init?.method === 'POST') {
    const paid = body.get('payment_intent')!
    calls.push(`refund:${paid.slice(3)}`)
    return Response.json({ id: `re_${paid}`, object: 'refund', created: Math.floor(Date.now() / 1000), amount: 10000, currency: 'usd', status: 'succeeded', payment_intent: paid, reason: 'requested_by_customer', metadata: { blawby_refund_id: body.get('metadata[blawby_refund_id]') } })
   }
   const [, , resource, id, action] = url.pathname.split('/')
   const paymentId = id!.replace(/^(pi|ch)_/u, '')
   const amount = amounts[paymentId]
   const charge = { id: `ch_${paymentId}`, object: 'charge', livemode: false, amount, amount_captured: statuses[paymentId] === 'succeeded' ? amount : 0, amount_refunded: 0, application_fee_amount: Math.round(amount * 0.014),
    currency: 'usd', created: 1_790_000_000, payment_intent: `pi_${paymentId}`, receipt_url: 'https://pay.stripe.com/receipts/order', billing_details: { email: 'buyer@example.com' } }
   const intent = () => ({ id: `pi_${paymentId}`, object: 'payment_intent', livemode: false, currency: 'usd', amount, amount_received: statuses[paymentId] === 'succeeded' ? amount : 0, status: statuses[paymentId], amount_capturable: amount,
    payment_method: 'pm_proof', latest_charge: ['succeeded', 'requires_capture'].includes(statuses[paymentId]!) ? { ...charge, amount_captured: statuses[paymentId!] === 'succeeded' ? charge.amount : 0 } : null, cancellation_reason: statuses[paymentId] === 'canceled' ? 'abandoned' : null, last_payment_error: null, metadata: { blawby_payment_id: paymentId } })
   if (resource === 'payment_intents' && action === 'capture' && declined.has(paymentId)) { calls.push(`capture:${paymentId}`); return Response.json({ error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } }, { status: 402 }) }
   if (resource === 'payment_intents' && action === 'capture') { assert.equal(Number(body.get('application_fee_amount')), Math.round(amount * 0.014)); calls.push(`capture:${paymentId}`); statuses[paymentId] = 'succeeded'; return Response.json(intent()) }
   if (resource === 'payment_intents' && action === 'cancel') { calls.push(`cancel:${paymentId}`); statuses[paymentId] = 'canceled'; return Response.json(intent()) }
   if (resource === 'payment_intents') return Response.json(intent())
   if (resource === 'charges') return Response.json(charge)
   throw new Error(`Unexpected Stripe request ${init?.method} ${url.pathname}`)
  })
  const lines = [{ product_variant_id: 'ruby', quantity: 1 }, { product_variant_id: 'celadon', quantity: 1 }]

  // The cart is priced at the studio: the set on the shelf from stock, Celadon made to order, and the rate its 8 kg parcel takes.
  const quote = await quoteOrder(db, ORG, { lines, delivery: { method: 'shipping', country: 'LA' } })
  assert.deepEqual(quote.lines.map(line => [line.product_variant_id, line.amount, line.available, line.made_to_order_quantity]), [['ruby', 6000, 1, 0], ['celadon', 3000, 0, 1]])
  assert.deepEqual([quote.weight_grams, quote.shipping_rates.map(rate => rate.id), quote.pickup_locations.map(location => location.id), quote.ship_to_countries], [8000, ['ems'], ['studio'], ['LA']])
  await assert.rejects(() => quoteOrder(db, ORG, { lines, delivery: { method: 'shipping', country: 'VN' } }), error => error instanceof HTTPError && (error.data as { code: string }).code === 'SHIPPING_UNAVAILABLE')

  const checkout = (key: string, cart = lines) => createOrderCheckout(db, env, {
   organizationId: ORG, buyerUserId: 'guest', lines: cart, delivery: { method: 'shipping', country: 'LA', shipping_rate_id: 'ems' },
   shipping_details: { name: 'Somchai', phone: null, address: { line1: 'Sisavangvong Road', city: 'Luang Prabang', country: 'LA' } },
   guest: { name: 'Somchai', email: 'somchai@example.com', phone: null }, note: 'Photo before it ships, please', idempotencyKey: key, origin: null,
  })
  // Renaming the zone keeps its rates' ids (a quoted rate stays valid); an id another editor deleted meanwhile is refused, not recreated.
  const rate = (id: string, name: string, amount: number, band: { min_weight_grams?: number; max_weight_grams?: number }) => ({ id, name, amount, min_weight_grams: band.min_weight_grams ?? null, max_weight_grams: band.max_weight_grams ?? null, min_subtotal: null, delivery_days_min: null, delivery_days_max: null })
  const renamed = await saveShippingZone(db, ORG, 'laos', { updated_at: NOW, location_id: 'studio', name: 'Laos by post', countries: ['LA'], rates: [rate('ems', 'EMS', 1000, { max_weight_grams: 10000 }), rate('freight', 'Freight', 5000, { min_weight_grams: 10000 })] })
  assert.deepEqual(renamed.rates.map(entry => entry.id).sort(), ['ems', 'freight'])
  // A save in the same instant as the last still advances the revision: a stale editor's revision never matches again.
  await db.prepare("UPDATE shipping_zones SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 'laos'").run()
  const bumped = await saveShippingZone(db, ORG, 'laos', { updated_at: '2999-01-01T00:00:00.000Z', location_id: 'studio', name: 'Laos by post', countries: ['LA'], rates: renamed.rates.map(entry => rate(entry.id, entry.name, entry.amount, { min_weight_grams: entry.min_weight_grams ?? undefined, max_weight_grams: entry.max_weight_grams ?? undefined })) })
  assert.equal(bumped.updated_at, '2999-01-01T00:00:00.001Z')
  await db.prepare("UPDATE shipping_zones SET updated_at = ? WHERE id = 'laos'").bind(renamed.updated_at).run()
  await assert.rejects(() => saveShippingZone(db, ORG, 'laos', { updated_at: renamed.updated_at, location_id: 'studio', name: 'Laos by post', countries: ['LA'], rates: [rate('ems', 'EMS', 1000, { max_weight_grams: 10000 }), rate('deleted-rate', 'Gone', 2000, {})] }),
    error => error instanceof HTTPError && (error.data as { code: string }).code === 'SHIPPING_ZONE_NOT_FOUND')
  // A save edited from the revision before the rename cannot drop rates it never saw.
  await assert.rejects(() => saveShippingZone(db, ORG, 'laos', { updated_at: NOW, location_id: 'studio', name: 'Laos', countries: ['LA'], rates: [rate('ems', 'EMS', 1000, { max_weight_grams: 10000 })] }),
    error => error instanceof HTTPError && (error.data as { code: string }).code === 'SHIPPING_ZONE_CHANGED')
  assert.deepEqual((await db.prepare("SELECT id FROM shipping_rates WHERE shipping_zone_id = 'laos' ORDER BY id").all()).results.map(row => row.id), ['ems', 'freight'])

  const handoff = await checkout('first-order')
  assert.deepEqual(await checkout('first-order'), handoff, 'the same key reopens the same checkout')
  assert.deepEqual(calls, ['create:10000'])
  const order = await db.prepare("SELECT o.id, o.number, o.status, o.ship_by IS NOT NULL AS dated, p.subject_type, p.amount FROM orders o JOIN payments p ON p.subject_id = o.id WHERE p.id = ?").bind(handoff.payment_id).first()
  assert.deepEqual({ ...order, id: undefined }, { id: undefined, number: 1001, status: 'pending', dated: 1, subject_type: 'order', amount: 10000 })

  // Authorization pays the order, opens its conversation, takes stock and opens its task, then Stripe captures.
  const authorized = (paymentId: string) => ({ id: `evt_${paymentId}`, type: 'payment_intent.amount_capturable_updated', account: 'acct_seller', livemode: false, data: { object: { id: `pi_${paymentId}`, metadata: { blawby_payment_id: paymentId } } } } as unknown as Stripe.Event)
  statuses[handoff.payment_id] = 'requires_capture'
  await processPaymentEvent(db, getStripe(env), authorized(handoff.payment_id), env)
  assert.deepEqual(calls, ['create:10000', `capture:${handoff.payment_id}`])
  const paid = await readOrder(db, ORG, { orderId: String(order!.id) })
  assert.equal(paid?.status, 'paid')
  const readyAction = (orderId: string, organizationId = ORG) => markOrderReady(db, { organizationId, orderId, actorId: 'host' })
  const orderError = (statusCode: number, code: string) => (error: unknown) =>
    error instanceof HTTPError && error.statusCode === statusCode && (error.data as { code: string }).code === code
  await assert.rejects(() => readyAction(paid!.id), orderError(409, 'ORDER_NOT_PICKUP'))
  assert.deepEqual(paid?.lines.map(line => [line.product_variant_id, line.made_to_order_quantity]), [['ruby', 0], ['celadon', 1]])
  assert.equal(paid?.guest?.email, 'somchai@example.com')
  assert.equal((await requirePayment(db, ORG, handoff.payment_id)).captured_amount, 10000)
  assert.deepEqual((await db.prepare('SELECT product_variant_id, available FROM inventory_levels ORDER BY product_variant_id').all()).results, [{ product_variant_id: 'celadon', available: 0 }, { product_variant_id: 'ruby', available: 0 }])
  assert.equal(await db.prepare("SELECT kind FROM conversations WHERE id = ?").bind(paid!.conversation_id).first('kind'), 'contact')
  assert.equal(await db.prepare("SELECT count(*) n FROM tasks WHERE kind = 'order_fulfillment' AND subject_type = 'order' AND subject_id = ? AND status = 'open' AND due_at IS NOT NULL").bind(paid!.id).first('n'), 1)
  // The ship task's card, read through the Tasks pane's merged context: the order's lines, and its first line's product (found, so the card has a
  // photo face; that product has no picture here).
  const shipTask = await db.prepare("SELECT id FROM tasks WHERE subject_id = ?").bind(paid!.id).first<{ id: string }>()
  // Read as the business's owner, who sees every task; the membership is gone again before the alerts below count owners.
  await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('card-owner',?,'verified','owner')").bind(ORG).run()
  const ownerView = await taskViewer(joinedMemberPrincipal({ organizationId: ORG, memberId: 'card-owner', userId: 'verified', role: 'owner' }, { env }))
  const shipCard = await getTask(db, ownerView, shipTask!.id)
  await db.prepare("DELETE FROM member WHERE id = 'card-owner'").run()
  assert.deepEqual([shipCard.title, shipCard.detail, shipCard.face, shipCard.image_url, shipCard.status_line],
   ['Ship order #1001 to Somchai', 'Chess set (Ruby reds) × 1, Chess set (Celadon) × 1', 'photo', null, 'Ship to LA'])
  // Settled as quoted (Ruby reds from stock, Celadon made to order): the quoted date, and the task due at the end of that day.
  assert.equal(paid?.ship_by, quote.ship_by)
  assert.equal(await db.prepare("SELECT due_at FROM tasks WHERE subject_id = ?").bind(paid!.id).first('due_at'), new Date(`${quote.ship_by}T23:59:00+07:00`).toISOString())
  await events.drain(env, 'payment.captured')
  assert.equal(await db.prepare("SELECT count(*) FROM usage_events WHERE resource='captured_volume' AND payment_id=?").bind(handoff.payment_id).first('count(*)'), 0)
  // The receipt lists what was paid as Shopify's does: subtotal, the shipping rate, total.
  const receipt = String(await db.prepare("SELECT email_json FROM guest_thread_deliveries WHERE email_json LIKE '%#1001 confirmed%'").first('email_json'))
  assert.match(receipt, /Subtotal[\s\S]*\$90\.00[\s\S]*EMS · \$10\.00/u)

  // Ruby reds is sold out now: a new cart cannot take it.
  await assert.rejects(() => checkout('second-order', [{ product_variant_id: 'ruby', quantity: 1 }, { product_variant_id: 'celadon', quantity: 1 }]), error => error instanceof HTTPError && (error.data as { code: string }).code === 'OUT_OF_STOCK')

  // A checkout opened while one was left loses it to a sale in the shop: authorization cancels it, nothing is captured or taken.
  await db.prepare("UPDATE inventory_levels SET available = 1 WHERE product_variant_id = 'ruby'").run()
  const raced = await checkout('raced-order')
  await db.prepare("UPDATE inventory_levels SET available = 0 WHERE product_variant_id = 'ruby'").run()
  statuses[raced.payment_id] = 'requires_capture'
  await processPaymentEvent(db, getStripe(env), authorized(raced.payment_id), env)
  assert.deepEqual(calls.slice(-1), [`cancel:${raced.payment_id}`])
  assert.equal(await db.prepare('SELECT o.status FROM orders o JOIN payments p ON p.subject_id = o.id WHERE p.id = ?').bind(raced.payment_id).first('status'), 'released')
  assert.equal((await requirePayment(db, ORG, raced.payment_id)).captured_amount, 0)
  assert.deepEqual((await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'celadon'").first('available')), 0)

  // A method Stripe captures at once (a redirect) for a set sold out meanwhile is refunded in full and its order released.
  await db.prepare("UPDATE inventory_levels SET available = 1 WHERE product_variant_id = 'ruby'").run()
  const redirected = await checkout('redirected-order')
  await db.prepare("UPDATE inventory_levels SET available = 0 WHERE product_variant_id = 'ruby'").run()
  statuses[redirected.payment_id] = 'succeeded'
  await processPaymentEvent(db, getStripe(env), { ...authorized(redirected.payment_id), id: `evt_succeeded_${redirected.payment_id}`, type: 'payment_intent.succeeded' } as unknown as Stripe.Event, env)
  assert.deepEqual(calls.slice(-1), [`refund:${redirected.payment_id}`])
  assert.equal(await db.prepare('SELECT o.status FROM orders o JOIN payments p ON p.subject_id = o.id WHERE p.id = ?').bind(redirected.payment_id).first('status'), 'released')
  assert.deepEqual(await db.prepare('SELECT captured_amount, refunded_amount FROM payments WHERE id = ?').bind(redirected.payment_id).first(), { captured_amount: 10000, refunded_amount: 10000 })

  // An order paid on authorization whose capture is declined, and whose authorization Stripe then cancels, gives its stock back and leaves nothing to ship.
  await db.prepare("UPDATE inventory_levels SET available = 1 WHERE product_variant_id = 'ruby'").run()
  const declinedCheckout = await checkout('declined-order')
  declined.add(declinedCheckout.payment_id)
  statuses[declinedCheckout.payment_id] = 'requires_capture'
  // Celadon is untracked when this order is paid, so nothing of its stock row is taken; tracking it again later must not give back what was never taken.
  await db.prepare("UPDATE product_variants SET inventory_tracked = 0 WHERE id = 'celadon'").run()
  const declinedOutcome = await processPaymentEvent(db, getStripe(env), authorized(declinedCheckout.payment_id), env).then(() => null, (error: unknown) => error)
  const declinedOrder = await db.prepare('SELECT o.id, o.status FROM orders o JOIN payments p ON p.subject_id = o.id WHERE p.id = ?').bind(declinedCheckout.payment_id).first<{ id: string; status: string }>()
  assert.ok(declinedOutcome instanceof Error, 'the declined capture fails the event')
  assert.deepEqual(calls.slice(-1), [`capture:${declinedCheckout.payment_id}`])
  assert.equal((await requirePayment(db, ORG, declinedCheckout.payment_id)).captured_amount, 0)
  assert.equal(declinedOrder?.status, 'paid', 'the order is paid before capture is tried')
  await assert.rejects(() => readyAction(declinedOrder!.id), orderError(409, 'ORDER_NOT_CAPTURED'))
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'ruby'").first('available'), 0)
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'celadon'").first('available'), 0)
  await db.prepare("UPDATE product_variants SET inventory_tracked = 1 WHERE id = 'celadon'").run()
  statuses[declinedCheckout.payment_id] = 'canceled'
  await processPaymentEvent(db, getStripe(env), { ...authorized(declinedCheckout.payment_id), id: `evt_canceled_${declinedCheckout.payment_id}`, type: 'payment_intent.canceled' } as unknown as Stripe.Event, env)
  assert.equal(await db.prepare('SELECT status FROM orders WHERE id = ?').bind(declinedOrder!.id).first('status'), 'cancelled')
  await assert.rejects(() => readyAction(declinedOrder!.id), orderError(409, 'ORDER_NOT_PAID'))
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'ruby'").first('available'), 1)
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'celadon'").first('available'), 0)
  assert.equal(await db.prepare("SELECT status FROM tasks WHERE subject_type = 'order' AND subject_id = ?").bind(declinedOrder!.id).first('status'), 'cancelled')
  // The buyer is told the order is off and was not charged, and the business that there is nothing to ship.
  await events.drain(env, 'order.cancelled')
  assert.equal(await db.prepare("SELECT count(*) n FROM guest_thread_deliveries WHERE email_json LIKE '%was cancelled%'").first('n'), 1)

  // A paid order refunded in full before it ships is cancelled too, and what it took from stock comes back.
  const refundedCheckout = await checkout('refunded-order')
  statuses[refundedCheckout.payment_id] = 'requires_capture'
  // The item's page shows its stock, so each change to it moves the site's cache revision.
  const siteRevision = () => db.prepare('SELECT id FROM public_resource_cache_invalidations WHERE organization_id = ? ORDER BY rowid DESC LIMIT 1').bind(ORG).first<string>('id')
  const unsold = await siteRevision()
  await processPaymentEvent(db, getStripe(env), authorized(refundedCheckout.payment_id), env)
  const sold = await siteRevision()
  assert.notEqual(sold, unsold)
  await events.drain(env, 'payment.captured')
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'ruby'").first('available'), 0)
  const refundedPayment = await requirePayment(db, ORG, refundedCheckout.payment_id)
  await reconcileRefundState(db, getStripe(env), refundedPayment, { id: `re_${refundedCheckout.payment_id}`, object: 'refund', created: Math.floor(Date.now() / 1000), amount: 10000, currency: 'usd', status: 'succeeded', payment_intent: `pi_${refundedCheckout.payment_id}`, reason: 'requested_by_customer', metadata: {} } as unknown as Stripe.Refund, env)
  assert.equal(await db.prepare('SELECT status FROM orders WHERE id = ?').bind(refundedPayment.subject_id).first('status'), 'cancelled')
  assert.notEqual(await siteRevision(), sold)
  await assert.rejects(() => readyAction(refundedPayment.subject_id!), orderError(409, 'ORDER_NOT_PAID'))
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'ruby'").first('available'), 1)
  assert.equal(await db.prepare("SELECT available FROM inventory_levels WHERE product_variant_id = 'celadon'").first('available'), 0)
  await events.drain(env, 'order.cancelled')
  assert.equal(await db.prepare("SELECT count(*) n FROM guest_thread_deliveries WHERE email_json LIKE '%was cancelled%'").first('n'), 2)
  // Each cancellation is an entry in its order's conversation, and the buyer's email is recorded on that entry.
  assert.equal(await db.prepare("SELECT count(*) n FROM messages m JOIN guest_thread_deliveries d ON d.message_id = m.id WHERE m.dedupe_key LIKE 'order:%:cancelled' AND m.event_name = 'order.cancelled' AND d.email_json LIKE '%was cancelled%'").first('n'), 2)

  // Insights reads each paid order once, on the day it was paid: a refund stays on its order and lowers net collected without removing the order.
  const orgRow = await db.prepare('SELECT slug, timezone, default_currency FROM organization WHERE id = ?').bind(ORG).first<{ slug: string; timezone: string; default_currency: string }>()
  const paidDays = await db.prepare("SELECT date(MIN(paid_at), '-1 day') AS start, date(MAX(paid_at), '+1 day') AS end FROM orders WHERE paid_at IS NOT NULL").first<{ start: string; end: string }>()
  const insights = await readInsightsPage(db, { locale: 'en', organizationId: ORG, slug: orgRow!.slug, timezone: orgRow!.timezone, defaultCurrency: orgRow!.default_currency, userId: '', analytics: true },
    'rates/orders', { start_date: paidDays!.start, end_date: paidDays!.end }, env)
  assert.deepEqual(Object.fromEntries(insights.metrics.map(metric => [metric.key, metric.display])), INSIGHTS_ORDERS_EXPECTED)
  assert.deepEqual(insights.list?.kind === 'rows' ? insights.list.rows.map(row => [row.label, ...row.cells]) : [], INSIGHTS_ORDERS_SOURCES_EXPECTED)

  // Exercise the captured order through the merchant and buyer routes using their own sessions.
  const origin = 'https://proof.example'
  const routeEnv = { ...env, BETTER_AUTH_URL: origin, NUXT_PUBLIC_PLATFORM_DOMAIN: origin, BETTER_AUTH_SECRET: 'local-order-permissions-test-secret', EMAIL_REPLY_SECRET: CHECKOUT_REPLY_SECRET }
  const auth = createAuth(routeEnv)
  const password = 'OrderPermissionProof123!'
  const passwordHash = await hashPassword(password)
  await db.prepare("INSERT INTO member(id,organizationId,userId,role) VALUES('foreign-admin','platform','other','admin')").run()
  for (const user of ['host', 'other', 'guest', 'verified']) {
   await db.prepare("INSERT INTO account(id,accountId,providerId,userId,password) VALUES(?,?,'credential',?,?)").bind(`credential-${user}`, user, user, passwordHash).run()
  }
  const cookie = async (user: string) => {
   const response = await auth.api.signInEmail({ body: { email: `${user}@example.com`, password }, asResponse: true })
   assert.equal(response.status, 200)
   return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  }
  const hostCookie = await cookie('host')
  const foreignCookie = await cookie('other')
  const buyerCookie = await cookie('guest')
  const accountCookie = await cookie('verified')
  const app = new H3()
  app.use(event => { event.context.organizationId = ORG })
  app.get('/api/dashboard/orders', async event => {
   const response = await listOrdersRoute(event)
   const { batchRoundTrips, singleStatementRoundTrips } = getRequestDataMetrics(event)
   assert.deepEqual([batchRoundTrips, singleStatementRoundTrips], [1, 0])
   return response
  })
  app.post('/api/dashboard/orders/:order_id/fulfill', fulfillOrderRoute)
  app.post('/api/dashboard/orders/:order_id/ready', orderReadyRoute)
  app.get('/api/public/orders/:activity_id', publicOrderReceiptRoute)
  app.post('/api/public/payments/:payment_id/return', paymentReturnRoute)
  app.get('/api/account/bookings/:booking_type/:record_id', buyerPurchaseRoute)
  app.get('/api/account/screen', accountScreenRoute)
  app.get('/api/dashboard/catalog', catalogRoute)
  app.get('/api/messages/:conversation_id', readConversationRoute)
  const workerRequest = (path: string, cookie: string, body?: Record<string, unknown>) => Object.assign(
   new Request(origin + path, { method: body ? 'POST' : 'GET', headers: { cookie, origin, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
   { runtime: { name: 'cloudflare', cloudflare: { env: routeEnv } } },
  )
  const request = (...args: Parameters<typeof workerRequest>) => app.request(workerRequest(...args))
  const returnOrderPayment = async (checkout: typeof handoff) => {
   const response = await request(`/api/public/payments/${checkout.payment_id}/return`, buyerCookie, { claim: checkout.purchase_claim })
   assert.equal(response.status, 200, await response.clone().text())
   return response.json()
  }
  const orderTool = (tool: string, args: Record<string, unknown>, cookie = hostCookie) =>
   executeMcpToolCall(new H3Event(workerRequest('/api/mcp', cookie)), tool, args)
  assert.ok(paid?.conversation_id)
  assert.deepEqual(await returnOrderPayment(handoff), {
   state: 'paid', kind: 'order', order_number: paid.number, activity_id: paid.conversation_id,
   receipt_token: (await createReplayableReservationCancelToken(CHECKOUT_REPLY_SECRET, paid.conversation_id)).token,
  })
  const ordersPath = '/api/dashboard/orders'
  const details = (org: string) => `${ordersPath}?org=${org}&conversation_id=${paid.conversation_id}`
  const ship = (org: string, cookie: string) => request(`${ordersPath}/${paid.id}/fulfill?org=${org}`, cookie, {
   carrier: 'Thailand Post EMS', tracking_number: 'EE123456789TH', tracking_url: null,
  })
  const task = () => db.prepare('SELECT status, version, closed_by_user_id FROM tasks WHERE organization_id = ? AND subject_id = ?').bind(ORG, paid.id).first()
  const buyerTranscript = () => conversationPageFor(db, env, 'guest', paid.conversation_id!)
  const previousTask = await task()
  const previousTranscript = await buyerTranscript()
  assert.equal((await request(details('payments'), hostCookie)).status, 403)
  assert.equal((await ship('payments', hostCookie)).status, 403)
  assert.equal((await request(details('payments'), foreignCookie)).status, 404)
  assert.equal((await ship('platform', foreignCookie)).status, 404)
  const foreignOrder = await request(details('platform'), foreignCookie)
  assert.equal(foreignOrder.status, 200)
  assert.deepEqual(await foreignOrder.json(), { order: null, capabilities: { can_fulfill_order: false, can_mark_order_ready: false, can_read_payment: false } })
  const mcpShip = { organization_id: ORG, order_id: paid.id, carrier: 'Thailand Post EMS' }
  await assert.rejects(() => orderTool('fulfill_order', mcpShip), { statusCode: 403 })
  await assert.rejects(() => orderTool('fulfill_order', { ...mcpShip, organization_id: 'platform' }, foreignCookie), { statusCode: 404 })
  assert.deepEqual(await orderTool('list_orders', { organization_id: 'platform', conversation_id: paid.conversation_id }, foreignCookie), { orders: [] })
  assert.deepEqual(await readOrder(db, ORG, { orderId: paid.id }), paid)
  assert.deepEqual(await task(), previousTask)
  assert.deepEqual((await buyerTranscript()).entries, previousTranscript.entries)

  await db.prepare("UPDATE member SET role='restaurant_manager' WHERE id='host-member'").run()
  const managerThread = await request(`/api/messages/${paid.conversation_id}`, hostCookie)
  assert.equal(managerThread.status, 200)
  assert.equal((await managerThread.json() as { conversation: { order_id: string } }).conversation.order_id, paid.id)
  const managerOrder = await request(details('payments'), hostCookie)
  assert.equal(managerOrder.status, 200)
  assert.ok(paid.payment?.receipt_url)
  const managerView = { ...paid, payment: { ...paid.payment, receipt_url: null } }
  assert.deepEqual(await managerOrder.json(), { order: managerView, capabilities: { can_fulfill_order: true, can_mark_order_ready: false, can_read_payment: false } })
  const managerList = await request(`${ordersPath}?org=payments&open=1`, hostCookie)
  assert.equal(managerList.status, 200)
  assert.deepEqual(await managerList.json(), { orders: [managerView] })
  assert.deepEqual(await orderTool('list_orders', { organization_id: ORG, conversation_id: paid.conversation_id }), { orders: [managerView] })
  const fulfillment = await ship('payments', hostCookie)
  assert.equal(fulfillment.status, 200)
  assert.equal((await fulfillment.json() as { order: { payment: { receipt_url: string | null } } }).order.payment.receipt_url, null)
  const shipped = await readOrder(db, ORG, { orderId: paid.id })
  assert.ok(shipped?.fulfilled_at)
  assert.equal(shipped.carrier, 'Thailand Post EMS')
  assert.deepEqual(await task(), { status: 'done', version: Number(previousTask?.version) + 1, closed_by_user_id: 'host' })
  assert.ok((await buyerTranscript()).entries.some(entry => entry.type === 'message' && entry.body.includes('EE123456789TH')))
  const mcpCheckout = await checkout('manager-mcp-fulfillment')
  statuses[mcpCheckout.payment_id] = 'requires_capture'
  await processPaymentEvent(db, getStripe(env), authorized(mcpCheckout.payment_id), env)
  const mcpOrderId = (await requirePayment(db, ORG, mcpCheckout.payment_id)).subject_id
  assert.ok(mcpOrderId)
  const mcpFulfillment = await orderTool('fulfill_order', { ...mcpShip, order_id: mcpOrderId }) as { order: { payment: { receipt_url: string | null } } }
  assert.equal(mcpFulfillment.order.payment.receipt_url, null)
  const mcpShipped = await readOrder(db, ORG, { orderId: mcpOrderId })
  assert.ok(mcpShipped?.fulfilled_at)
  assert.equal(mcpShipped.carrier, mcpShip.carrier)
  await db.prepare("UPDATE member SET role='admin' WHERE id='host-member'").run()
  const adminOrder = await request(details('payments'), hostCookie)
  assert.equal(adminOrder.status, 200)
  assert.deepEqual(await adminOrder.json(), { order: shipped, capabilities: { can_fulfill_order: false, can_mark_order_ready: false, can_read_payment: true } })

  const startPickup = async (idempotencyKey: string, variant = 'celadon') => {
    const lines = [{ product_variant_id: variant, quantity: 1 }]
    const delivery = { method: 'pickup', location_id: 'studio' } as const
    const { quote_revision } = await quoteOrder(db, ORG, { lines, delivery })
    return createOrderCheckout(db, env, { organizationId: ORG, buyerUserId: 'guest', lines, delivery, quote_revision,
      guest: { name: 'Somchai', email: 'somchai@example.com', phone: null }, idempotencyKey, origin: null })
  }
  const pickupCheckout = await startPickup('pickup-order')
  statuses[pickupCheckout.payment_id] = 'requires_capture'
  await processPaymentEvent(db, getStripe(env), authorized(pickupCheckout.payment_id), env)
  const pickupPayment = await requirePayment(db, ORG, pickupCheckout.payment_id)
  const pickupId = pickupPayment.subject_id!
  const pickup = await readOrder(db, ORG, { orderId: pickupId })
  assert.ok(pickup?.conversation_id)
  const pickupState = () => db.prepare(`SELECT o.status, o.ready_at, o.fulfilled_at, p.captured_amount, p.refunded_amount, t.status AS task_status
    FROM orders o JOIN payments p ON p.subject_id = o.id JOIN tasks t ON t.subject_id = o.id AND t.kind = 'order_fulfillment' WHERE o.id = ?`).bind(pickupId).first()
  assert.deepEqual(await pickupState(), { status: 'paid', ready_at: null, fulfilled_at: null, captured_amount: 3000, refunded_amount: 0, task_status: 'open' })
  const pickupDetail = `${ordersPath}?org=payments&conversation_id=${pickup.conversation_id}`
  const claimedPickup = await request(`/api/public/payments/${pickupCheckout.payment_id}/return`, accountCookie, { claim: pickupCheckout.purchase_claim })
  assert.equal(claimedPickup.status, 200, await claimedPickup.text())
  const readyPath = `${ordersPath}/${pickupId}/ready?org=payments`
  const toolArgs = { organization_id: ORG, order_id: pickupId }
  const confirmation = `/api/public/orders/${pickup.conversation_id}`
  const buyerPurchase = `/api/account/bookings/payment/${pickupCheckout.payment_id}`
  const purchaseDocument = '/api/account/screen?' + new URLSearchParams({ path: `/dashboard/account/activity/payment/${pickupCheckout.payment_id}` })
  const { token: receiptToken } = await createReplayableReservationCancelToken(CHECKOUT_REPLY_SECRET, pickup.conversation_id)
  const signedReceipt = async (path: string, token: string) => {
    const read = workerRequest(path, '')
    read.headers.set('authorization', `Bearer ${token}`)
    return app.request(read)
  }
  const readPickup = async (ready_at: string | null, fulfilled_at: string | null, canMarkReady: boolean) => {
    const receipts = await Promise.all([request(pickupDetail, hostCookie), signedReceipt(confirmation, receiptToken), request(buyerPurchase, accountCookie)])
    for (const receipt of receipts) assert.equal(receipt.status, 200, await receipt.clone().text())
    const [merchant, guest, buyer] = await Promise.all(receipts.map(async response => response.json())) as [
      { order: OrderRecord; capabilities: { can_mark_order_ready: boolean; can_fulfill_order: boolean } }, OrderRecord, { booking: { order: OrderRecord; location_title: string } },
    ]
    assert.equal(merchant.capabilities.can_mark_order_ready, canMarkReady)
    assert.equal(merchant.capabilities.can_fulfill_order, !canMarkReady && fulfilled_at === null)
    for (const order of [merchant.order, guest, buyer.booking.order]) {
      assert.deepEqual({ status: order.status, ready_at: order.ready_at, fulfilled_at: order.fulfilled_at }, { status: 'paid', ready_at, fulfilled_at })
    }
    const documentResponse = await request(purchaseDocument, accountCookie)
    assert.equal(documentResponse.status, 200, await documentResponse.clone().text())
    const document = await documentResponse.json() as { title: string; rows: Array<{ id: string; label: string; value?: string; summary?: string }> }
    assert.equal(document.title, 'Paid')
    const pickupStatus = fulfilled_at ? 'Collected' : ready_at ? 'Ready for pickup' : 'Paid'
    assert.equal(document.rows.find(row => row.id === 'pickup')?.summary, `${buyer.booking.location_title} · ${pickupStatus}`)
    assert.equal(document.rows.find(row => row.id === 'amount-paid')?.value, '$30.00')
  }
  assert.equal((await request(confirmation, '')).status, 401)
  assert.equal((await signedReceipt(`/api/public/orders/${pickup.number}`, receiptToken)).status, 404)
  assert.equal((await request(buyerPurchase, foreignCookie)).status, 404)
  assert.equal((await request(purchaseDocument, buyerCookie)).status, 401)
  assert.equal((await request(purchaseDocument, foreignCookie)).status, 404)
  assert.equal((await request(purchaseDocument, hostCookie)).status, 404)
  assert.equal((await request(`${ordersPath}/${pickupId}/ready?org=platform`, foreignCookie, {})).status, 404)
  await assert.rejects(() => orderTool('mark_order_ready', { ...toolArgs, organization_id: 'platform' }, foreignCookie), { statusCode: 404 })
  await db.prepare("UPDATE member SET role='kitchen' WHERE id='host-member'").run()
  assert.equal((await request(readyPath, hostCookie, {})).status, 403)
  await assert.rejects(() => orderTool('mark_order_ready', toolArgs), { statusCode: 403 })
  await db.prepare("UPDATE member SET role='restaurant_manager' WHERE id='host-member'").run()
  await readPickup(null, null, true)
  const [rest, mcp] = await Promise.all([request(readyPath, hostCookie, {}), orderTool('mark_order_ready', toolArgs)])
  assert.equal(rest.status, 200, await rest.clone().text())
  const { order: firstReady, capabilities } = await rest.json() as { order: OrderRecord; capabilities: Record<string, boolean> }
  const { order: secondReady } = mcp as { order: OrderRecord }
  assert.ok(firstReady.ready_at)
  assert.deepEqual(capabilities, { can_fulfill_order: true, can_mark_order_ready: false, can_read_payment: false })
  assert.equal(firstReady.payment?.receipt_url, null)
  assert.equal(secondReady.ready_at, firstReady.ready_at)
  assert.equal((await readyAction(pickupId)).ready_at, firstReady.ready_at)
  assert.deepEqual(await pickupState(), { status: 'paid', ready_at: firstReady.ready_at, fulfilled_at: null, captured_amount: 3000, refunded_amount: 0, task_status: 'open' })
  await readPickup(firstReady.ready_at, null, false)
  await assert.rejects(() => conversationPageFor(db, env, 'guest', pickup.conversation_id!), orderError(404, 'THREAD_NOT_FOUND'))
  const pickupMessages = () => conversationPageFor(db, env, 'verified', pickup.conversation_id!)
  const readyMessage = `Order #${firstReady.number} is ready for pickup at Studio.`
  assert.equal((await pickupMessages()).entries.filter(entry => entry.type === 'message' && entry.body === readyMessage).length, 1)
  const collectionPath = `${ordersPath}/${pickupId}/fulfill?org=payments`
  const collections = await Promise.all([request(collectionPath, hostCookie, {}), request(collectionPath, hostCookie, {})])
  assert.deepEqual(collections.map(response => response.status).sort(), [200, 409])
  const collected = await readOrder(db, ORG, { orderId: pickupId })
  assert.ok(collected)
  assert.ok(collected.fulfilled_at)
  assert.deepEqual(await pickupState(), { status: 'paid', ready_at: firstReady.ready_at, fulfilled_at: collected.fulfilled_at, captured_amount: 3000, refunded_amount: 0, task_status: 'done' })
  await readPickup(firstReady.ready_at, collected.fulfilled_at, false)
  assert.equal((await pickupMessages()).entries.filter(entry => entry.type === 'message' && entry.body === `Order #${firstReady.number} was collected.`).length, 1)
  await assert.rejects(() => readyAction(pickupId), orderError(409, 'ORDER_FULFILLED'))

  // The business's record of the purchase is named by what it costs and who paid; paid, never captured or refunded is the line beneath, with its day.
  await db.prepare("UPDATE member SET role='owner' WHERE id='host-member'").run()
  // Who paid is the account the payment records as its buyer; the name typed at checkout is the guest's.
  const purchaseFacts = await db.prepare("SELECT p.amount, p.created_at, u.name AS payer FROM payments p JOIN user u ON u.id = p.buyer_user_id WHERE p.id = ?")
    .bind(pickupCheckout.payment_id).first<{ amount: number; created_at: string; payer: string }>()
  assert.equal(purchaseFacts?.amount, 3000)
  assert.ok(purchaseFacts.payer)
  // The day is the studio's own, which runs ahead of UTC.
  const purchasedOn = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'Asia/Bangkok' }).format(new Date(purchaseFacts.created_at))
  const hostPurchase = async () => {
    const response = await request(purchaseScreenEndpoint('payments', pickupCheckout.payment_id, 'detail'), hostCookie)
    assert.equal(response.status, 200, await response.clone().text())
    const record = await response.json() as { title: string; rows: Array<{ id: string; label: string }> }
    return [record.title, ...['summary', 'buyer'].map(id => record.rows.find(row => row.id === id)?.label)]
  }
  assert.deepEqual(await hostPurchase(), ['Chess set', `Paid · ${purchasedOn}`, purchaseFacts.payer])
  for (const [captured, refunded, state] of [[0, 0, 'Not paid'], [3000, 3000, 'Refunded']] as const) {
    await db.prepare('UPDATE payments SET captured_amount = ?, refunded_amount = ? WHERE id = ?').bind(captured, refunded, pickupCheckout.payment_id).run()
    assert.deepEqual(await hostPurchase(), ['Chess set', `${state} · ${purchasedOn}`, purchaseFacts.payer], state)
  }
  await db.prepare('UPDATE payments SET captured_amount = 3000, refunded_amount = 0 WHERE id = ?').bind(pickupCheckout.payment_id).run()
  await db.prepare("UPDATE member SET role='restaurant_manager' WHERE id='host-member'").run()

  // Installed clients can still call the existing collection API on a paid pickup.
  const legacyCheckout = await startPickup('legacy-client-pickup')
  statuses[legacyCheckout.payment_id] = 'requires_capture'
  await processPaymentEvent(db, getStripe(env), authorized(legacyCheckout.payment_id), env)
  const legacyId = (await requirePayment(db, ORG, legacyCheckout.payment_id)).subject_id!
  const legacyCollection = await request(`${ordersPath}/${legacyId}/fulfill?org=payments`, hostCookie, {})
  assert.equal(legacyCollection.status, 200, await legacyCollection.clone().text())
  const legacyOrder = await readOrder(db, ORG, { orderId: legacyId })
  assert.ok(legacyOrder?.fulfilled_at)
  assert.equal(legacyOrder.ready_at, null)

  await db.batch([
    db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('dish','tea',?,'Thai tea','thai-tea','host','host')").bind(ORG),
    db.prepare("INSERT INTO product_publications(organization_id,product_id,published,created_by,updated_by) VALUES(?,'tea',1,'host','host')").bind(ORG),
    db.prepare("INSERT INTO product_locations(organization_id,product_id,location_id,active,published,created_by,updated_by) VALUES(?,'tea','studio',1,1,'host','host')").bind(ORG),
    db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('tea-large',?,'tea','Large','host','host')").bind(ORG),
    db.prepare("INSERT INTO prices(id,organization_id,product_variant_id,currency,unit_amount,tax_behavior,created_by,updated_by) VALUES('tea-price',?,'tea-large','USD',500,'exclusive','host','host')").bind(ORG),
  ])
  const dishCheckout = await startPickup('dish-pickup', 'tea-large')
  statuses[dishCheckout.payment_id] = 'requires_capture'
  await processPaymentEvent(db, getStripe(env), authorized(dishCheckout.payment_id), env)
  const dishPayment = await requirePayment(db, ORG, dishCheckout.payment_id)
  const dishId = dishPayment.subject_id!
  const dish = await readOrder(db, ORG, { orderId: dishId })
  assert.deepEqual(dish?.lines.map(line => [line.title, line.variant_title, line.product_variant_id, line.unit_amount]), [['Thai tea', 'Large', 'tea-large', 500]])
  assert.deepEqual([dish?.status, dish?.location_id, dish?.ready_at, dish?.fulfilled_at, dishPayment.captured_amount], ['paid', 'studio', null, null, 500])
  assert.ok(dish?.conversation_id)
  assert.deepEqual(await returnOrderPayment(dishCheckout), {
   state: 'paid', kind: 'order', order_number: dish.number, activity_id: dish.conversation_id,
   receipt_token: (await createReplayableReservationCancelToken(CHECKOUT_REPLY_SECRET, dish.conversation_id)).token,
   pickup_cart: { location_id: 'studio', lines: [{ product_variant_id: 'tea-large', quantity: 1 }] },
  })
  await t.test('readiness that commits during collection keeps order, task and message times in sequence', async race => {
   race.mock.timers.enable({ apis: ['Date'], now: Date.now() })
   let readyAt: string | null = null
   const collectingDb = new Proxy(db, { get(target, key) {
    if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
     if (readyAt === null) {
      race.mock.timers.tick(1)
      const dishReady = await request(`${ordersPath}/${dishId}/ready?org=payments`, hostCookie, {})
      assert.equal(dishReady.status, 200, await dishReady.clone().text())
      const readyDish = await readOrder(db, ORG, { orderId: dishId })
      assert.ok(readyDish?.ready_at)
      assert.equal(readyDish.fulfilled_at, null)
      readyAt = readyDish.ready_at
     }
     return target.batch(statements)
    }
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
   } })
   await fulfillOrder(collectingDb, env, { organizationId: ORG, orderId: dishId, actorId: 'host', carrier: null, tracking_number: null, tracking_url: null })
   const finalDish = await readOrder(db, ORG, { orderId: dishId })
   assert.ok(finalDish?.fulfilled_at && finalDish.ready_at)
   assert.equal(finalDish.ready_at, readyAt)
   assert.ok(finalDish.fulfilled_at >= finalDish.ready_at)
   const closure = await db.prepare(`SELECT t.closed_at, m.occurred_at FROM tasks t JOIN messages m ON m.dedupe_key = ?
     WHERE t.organization_id = ? AND t.dedupe_key = ?`).bind(`order:${dishId}:fulfilled`, ORG, `order_fulfillment:${dishId}`).first()
   assert.deepEqual(closure, { closed_at: finalDish.fulfilled_at, occurred_at: finalDish.fulfilled_at })
  })

  await t.test('independent guests on one network can start checkout and a saved order reopens at the buyer limit', async () => {
   const app = new H3()
   app.use(event => {
    event.context.organizationId = event.url.hostname === 'platform.proof.example' ? 'platform' : ORG
    event.context.tenantType = 'tenant'
    event.context.tenantHost = event.url.hostname
   })
   app.post('/api/public/orders', publicOrderRoute)
   app.post('/api/public/memberships', publicMembershipRoute)
   const request = (hostname: string, operation: 'orders' | 'memberships', body: object, cookie = '') => app.request(Object.assign(
    new Request(`https://${hostname}/api/public/${operation}`, {
     method: 'POST',
     headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.41', cookie },
     body: JSON.stringify(body),
    }), { runtime: { name: 'cloudflare', cloudflare: { env: { ...env, E2E_ALLOW_DEV_ROUTES: 'true' } } } },
   ))
   const submit = (key: string, options: { cookie?: string; unavailable?: boolean; otherTenant?: boolean } = {}) => request(
    options.otherTenant ? 'platform.proof.example' : 'proof.example', 'orders', {
     idempotency_key: `admission-${key}`, lines: [{ product_variant_id: options.unavailable ? 'unlisted' : 'celadon', quantity: 1 }],
     delivery: { method: 'pickup', location_id: 'studio' }, guest_name: 'Shop guest', guest_email: 'guest@example.com',
    }, options.cookie,
   )
   const started = async (response: Response) => {
    assert.equal(response.status, 201, await response.clone().text())
    return await response.json() as { payment_id: string; pay_path: string; purchase_claim: string; expires_at: string }
   }
   const providerCallsBefore = calls.length
   const firstResponse = await submit('first')
   const first = await started(firstResponse)
   const cookie = firstResponse.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
   assert.ok(cookie)

   const sharedNetwork = [first.payment_id]
   for (let index = 1; index < 50; index++) sharedNetwork.push((await started(await submit(`guest-${index}`))).payment_id)
   const persisted = await db.prepare(`SELECT count(*) AS orders, count(DISTINCT p.id) AS payments,
     count(DISTINCT u.id) AS anonymous_buyers, count(DISTINCT p.stripe_payment_intent_id) AS payment_intents
     FROM payments p JOIN orders o ON o.id=p.subject_id AND o.organization_id=p.organization_id AND o.buyer_user_id=p.buyer_user_id
     JOIN user u ON u.id=p.buyer_user_id AND u.isAnonymous=1
     WHERE p.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(sharedNetwork)).first()
   assert.deepEqual(persisted, { orders: 50, payments: 50, anonymous_buyers: 50, payment_intents: 50 })

   for (let attempt = 2; attempt <= 5; attempt++) await started(await submit(`repeat-buyer-${attempt}`, { cookie }))
   const limited = await submit('repeat-buyer-6', { cookie })
   assert.equal(limited.status, 429)
   assert.match(await limited.text(), /Too many requests/u)
   assert.deepEqual(await started(await submit('first', { cookie })), first)
   const differentBuyer = await submit('first', { cookie: hostCookie })
   assert.equal(differentBuyer.status, 403)
   assert.equal((await differentBuyer.json() as { data: { code: string } }).data.code, 'CHECKOUT_BUYER_MISMATCH')
   const otherTenant = await submit('other-tenant', { cookie, otherTenant: true })
   assert.equal(otherTenant.status, 409, await otherTenant.clone().text())
   assert.equal((await otherTenant.json() as { data: { code: string } }).data.code, 'ITEM_UNAVAILABLE')
   assert.equal(otherTenant.headers.getSetCookie().length, 0, 'the existing guest reached the other tenant')
   const membership = await request('proof.example', 'memberships', { idempotency_key: 'admission-membership' }, cookie)
   assert.equal(membership.status, 400, await membership.clone().text())
   assert.equal((await membership.json() as { data: { field: string } }).data.field, 'product_id')

   await db.batch([
    db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('experience','studio-membership',?,'Open Studio','open-studio','host','host')").bind(ORG),
    db.prepare("INSERT INTO product_publications(organization_id,product_id,published,created_by,updated_by) VALUES(?,'studio-membership',1,'host','host')").bind(ORG),
    db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('monthly',?,'studio-membership','Monthly','host','host')").bind(ORG),
    db.prepare("INSERT INTO prices(id,organization_id,product_variant_id,currency,unit_amount,type,recurring_interval,recurring_interval_count,created_by,updated_by) VALUES('monthly-price',?,'monthly','USD',3000,'recurring','month',1,'host','host')").bind(ORG),
   ])
   const membershipBody = {
    product_id: 'studio-membership', product_variant_id: 'monthly', idempotency_key: 'admission-membership-checkout',
    guest_name: 'Shop guest', guest_email: 'guest@example.com',
   }
   const memberCheckout = await request('proof.example', 'memberships', membershipBody, cookie)
   assert.equal(memberCheckout.status, 201, await memberCheckout.clone().text())
   const memberReplay = await request('proof.example', 'memberships', membershipBody, cookie)
   assert.equal(memberReplay.status, 201, await memberReplay.clone().text())
   assert.deepEqual(await memberReplay.json(), await memberCheckout.json())
   const orderBuyer = await db.prepare('SELECT buyer_user_id FROM payments WHERE id=?').bind(first.payment_id).first('buyer_user_id')
   assert.deepEqual(membershipKeys, Array(2).fill(`membership:${ORG}:${orderBuyer}:admission-membership-checkout`))

   // A new browser for every submission still draws from the same pool. An
   // unavailable item exercises admission without opening another Stripe intent.
   for (let index = 0; index < 59; index++) {
    const declined = await submit(`rotate-${index}`, { unavailable: true })
    assert.equal(declined.status, 409, await declined.clone().text())
   }
   const guestCount = await db.prepare('SELECT count(*) AS buyers FROM user WHERE isAnonymous=1').first()
   const networkLimited = await submit('network-limited')
   assert.equal(networkLimited.status, 429)
   assert.deepEqual(await networkLimited.json(), { error: 'Too many requests. Please try again later.' })
   assert.equal(networkLimited.headers.getSetCookie().length, 0)
   assert.deepEqual(await db.prepare('SELECT count(*) AS buyers FROM user WHERE isAnonymous=1').first(), guestCount)
   assert.deepEqual(await db.prepare(`SELECT count(DISTINCT o.id) AS orders, count(DISTINCT p.id) AS payments
     FROM payments p JOIN orders o ON o.id=p.subject_id AND o.organization_id=p.organization_id
     WHERE p.idempotency_key LIKE 'checkout:%:admission-%'`).first(), { orders: 54, payments: 54 })
   assert.equal(calls.length - providerCallsBefore, 54)
  })
 } finally { await runtime.dispose() }
})

test('a month whose refunds exceed what it took falls below the earnings chart\'s zero line, spoken as its net', { timeout: 120_000 }, async () => {
 const { db, runtime } = await boot()
 try {
  // Zero sits two thirds up a $300 to -$150 range. February took $300 by card; March took $100 by card and refunded $250 in cash on a booking.
  await db.batch([
   db.prepare("INSERT INTO products(kind,id,organization_id,name,slug,created_by,updated_by) VALUES('stay','home',?,'Garden flat','garden-flat','host','host')").bind(ORG),
   db.prepare("INSERT INTO product_variants(id,organization_id,product_id,name,created_by,updated_by) VALUES('home-variant',?,'home','Night','host','host')").bind(ORG),
   db.prepare(`INSERT INTO bookings(id,organization_id,user_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,currency,channel,owner)
     VALUES('stay',?,'guest','home','home-variant','2026-03-01','2026-03-05','UTC',1,1,0,0,'confirmed','{}',10000,'USD','direct','app')`).bind(ORG),
   ...[['february', 30000, '2026-02-10T00:00:00.000Z'], ['march', 10000, '2026-03-02T00:00:00.000Z']].map(([id, amount, at]) => db.prepare(`INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,currency,amount,captured_amount,price_snapshot_json,created_at,updated_at)
     VALUES(?,?,'guest','acct_seller',0,'booking','stay','USD',?,?,'{"title":"Garden flat"}',?,?)`).bind(id, ORG, amount, amount, at, at)),
   db.prepare(`INSERT INTO offline_payments(id,organization_id,booking_id,amount_minor,currency,method,paid_on,purpose,idempotency_key,created_by)
     VALUES('cash-refund',?,'stay',-25000,'USD','cash','2026-03-04','payment','cash-refund','host')`).bind(ORG),
  ])
  const performance = preparePaymentPerformance(ORG, 2026, '2026-03', true)
  const report = performance.read(await executeBatch(db, performance.queries), ORG)
  assert.deepEqual(report.months.filter(month => month.total).map(month => [month.month, month.paid, month.refunded, month.total]), [['2026-02', 30000, 0, 30000], ['2026-03', 10000, 25000, -15000]])
  assert.deepEqual(report.items.map(item => [item.title, item.paid]), [['Garden flat', -15000]])
  const chart = monthsChart(report.months.map(row => ({ month: row.month, parts: earningsParts(row) })), { locale: 'en-US', currency: 'USD', current: '2026-03', selected: '2026-03', label: 'Earnings by month', hidden: 'hidden',
   previous_label: 'Previous', next_label: 'Next', open: month => ({ to: month, document: { kind: 'catalog_screen' as const, endpoint: `/api/${month}` } }) })
    assert.equal(chart.zero, 66.66666666666666)
  assert.deepEqual(chart.ticks, ['$300', '$150', '$0', '-$150'])
  assert.deepEqual([chart.bars[1], chart.bars[2]].map(bar => ({ height: bar!.height, below: bar!.below, spoken: bar!.spoken })), [{ height: 66.66666666666666, below: undefined, spoken: 'Feb $300.00' }, { height: 0, below: 33.33333333333333, spoken: 'Mar -$150.00' }])
  await db.batch([
   ...[['airbnb', 18_000, '2026'], ['booking_com', 8_000, '2026'], ['vrbo', 6_000, '2026'], ['direct', 7_000, '2026'], ['airbnb', 5_000, '2025']].map(([channel, amount, year]) => db.prepare(`INSERT INTO bookings
     (id,organization_id,user_id,product_id,product_variant_id,starts_at,ends_at,timezone,party_size,adults,children,infants,status,policy_json,total_minor,currency,channel,owner,provider,external_booking_id)
     VALUES(?,?,'guest','home','home-variant',?,?,'Asia/Bangkok',1,1,0,0,'confirmed','{}',?,'USD',?,'channel','channex',?)`)
     .bind(`${channel}-${year}`, ORG, `${year}-03-31T19:00:00.000Z`, `${year}-04-03T04:00:00.000Z`, amount, channel, `${channel}-${year}`)),
  ])
  // Four equal lines share the 2 cents a refund left of their order: none is below zero, and they sum to what was kept.
  await db.prepare(`INSERT INTO payments(id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,currency,amount,captured_amount,refunded_amount,price_snapshot_json,created_at,updated_at)
    VALUES('four-lines',?,'guest','acct_seller',0,'order','USD',400,400,398,?,'2026-05-10T00:00:00.000Z','2026-05-10T00:00:00.000Z')`)
    .bind(ORG, JSON.stringify({ title: 'A and 3 more', order: { lines: ['A', 'B', 'C', 'D'].map(title => ({ title, amount: 100 })) } })).run()
  // $100 toward July's rent was recorded in June. In July another $50 came in for it, and the $100 went back.
  await db.batch([['june', 10000, '2026-06-20'], ['july', 5000, '2026-07-05'], ['july-back', -10000, '2026-07-06']].map(([id, amount, day]) => db.prepare(`INSERT INTO offline_payments
    (id,organization_id,booking_id,amount_minor,currency,method,paid_on,purpose,period_start,idempotency_key,created_by) VALUES(?,?,'stay',?,'USD','cash',?,'payment','2026-07-01',?,'host')`).bind(id, ORG, amount, day, id)))
  const read = async (month: string) => {
   const plan = preparePaymentPerformance(ORG, 2026, month, true)
   const { items, statistics } = plan.read(await executeBatch(db, plan.queries), ORG)
   return [items.map(item => [item.title, item.paid]), statistics.map(row => row.display)]
  }
  assert.deepEqual(await read('2026-05'), [[['A', 1], ['C', 1]], ['1', '$0.02']])
  // July is $50 down, and the $50 it received is still one payment of $50.
  assert.deepEqual(await read('2026-07'), [[['Garden flat', -5000]], ['1', '$50.00']])
  const aprilPlan = preparePaymentPerformance(ORG, 2026, '2026-04', true, true)
  const april = aprilPlan.read(await executeBatch(db, aprilPlan.queries), ORG)
  assert.deepEqual(april.channel_reservations, [
   { channel: 'airbnb', currency: 'USD', count: 1, amount: 18_000, upcoming: 0, upcoming_count: 0 },
   { channel: 'booking_com', currency: 'USD', count: 1, amount: 8_000, upcoming: 0, upcoming_count: 0 },
   { channel: 'direct', currency: 'USD', count: 1, amount: 7_000, upcoming: 0, upcoming_count: 0 },
   { channel: 'vrbo', currency: 'USD', count: 1, amount: 6_000, upcoming: 0, upcoming_count: 0 },
  ])
  assert.deepEqual(april.breakdown.filter(row => row.key.startsWith('channel_')).map(row => row.label),
   ['Airbnb reservations', 'Booking.com reservations', 'Direct', 'Vrbo reservations'])
  assert.partialDeepStrictEqual(april.months[3], { month: '2026-04', channels: 39_000, total: 39_000 })
  assert.partialDeepStrictEqual(april.comparison!.months[3], { month: '2025-04', channels: 5_000, total: 5_000 })
 } finally { await runtime.dispose() }
})
