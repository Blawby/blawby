import type Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { execute, executeBatch, queryAll, queryAllPages, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publishEvent } from '~/server/events'
import { BusinessWakeFailure } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import { paymentsStripe, readStripeCheckoutSetup, servicedStripeAccount } from '~/server/utils/stripe-connect'
import { isStayInstallments, type StayInstallment } from '~/shared/stay-installments'
import { addLocalDays, formatCalendarDate, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { isChannelManagedStay } from '~/shared/bookings'
import { captureBalanceJson, paymentApplicationFee, paymentFeeMode } from './fee-treatment'
import { quotePaymentsBillingFx } from './fx'
import type { Payment } from './index'
import { RENT_LEDGER_PAYMENT_SQL, MONEY_REQUEST_MESSAGE, moneyWithRequest, readStayMoney, readUnpaidRow, receiptsAre, receiptsChanged, rentChargedAt, rentLabel, moneyRequest, moneyRequestRefusalText, type MoneyRequestRefusal, stayDues, stayMoney, stayMoneyTaskQueries, ledgerStay, type StayMoneyFacts } from '~/server/domain/unpaid'
import { rentState, rentBooking, rentSettings, rentSettingQuery, rentReviewKey, writeRentSetting, type RentBooking, type RentSettings } from '~/server/domain/rent-settings'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { operationDedupeKey, sendScheduledGuestReply, type MessageFacts } from '~/server/domain/guest-threads/operations'
import { findMessageByDedupeKey } from '~/server/domain/conversations'
import { creationRequestHash } from '~/server/utils/organization-events'
import { chargeableMinor, isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { platformText } from '~/shared/platform-locales'
import type { OneTimeRentCategory } from '~/shared/lease-rent'
import { guestEmailRefusal } from '~/server/utils/email-delivery'

/**
 * A long stay's later months (#1907). Stripe collects them: each is a draft
 * invoice on the business's connected account. Stripe charges the card
 * saved at checkout, and Blawby records paid invoices and cancels unpaid
 * ones when the stay is cancelled.
 */

const BOOKING_KEY = 'blawby_booking_id'

const openInvoice = `subject_type='booking' AND captured_amount=0
  AND json_extract(price_snapshot_json, '$.rent_link') = 1`
const openRentLink = `${openInvoice} AND ${RENT_LEDGER_PAYMENT_SQL}`

/** The open invoices that pay toward any of a JSON list of months: the month's own, and a request covering it. '' is a stay's balance. */
const openRentForMonths = `${openRentLink} AND EXISTS (SELECT 1 FROM json_each(?) AS month
  WHERE month.value = json_extract(price_snapshot_json,'$.installment.period_start')
     OR month.value IN (SELECT coalesce(json_extract(covered.value,'$.period_start'),'') FROM json_each(price_snapshot_json,'$.request.covers') AS covered))`

export const openStayInvoiceSql = (booking: string, includeExpenses = false) => `EXISTS (SELECT 1 FROM payments WHERE
  organization_id=${booking}.organization_id AND subject_id=${booking}.id AND ${includeExpenses ? openInvoice : openRentLink})`

type AuthorizedRent = { sessionId: string; customer: string; paymentMethod: string; stripeAccount: string; maxMinor: number; expectedMinor: number; expectedDate: string }
type Covered = NonNullable<NonNullable<RentSettings['autopay']>['requested_covers']>
type RentSnapshot = { invoice_id: string; installment: { period_start: string | null; period_end: string | null }; autopay_session_id?: string; request?: { key?: string; covers: Covered; one_time_category?: OneTimeRentCategory; note?: string } }
type RentInvoiceInput = { organizationId: string; bookingId: string; allowFuture?: boolean }
  & ({ periodStart: string } | { periodStart: null; request: {
    amountMinor: number; covers: Covered; key?: string; oneTime?: { category: OneTimeRentCategory; note?: string }
    /** The stay as the amount was checked against it: any change to it since stops the write. */
    read?: { booking: RentBooking; stay: StayMoneyFacts }
    /** Writes the request with the message that carries its page. */
    commit?: (payUrl: string, queries: BatchQuery[]) => Promise<void>
    /** Withdraws the unanswered autopay invitation the request takes the place of. */
    withdraw?: () => Promise<void>
  } })

const longDate = (day: string) => formatCalendarDate(day, 'en', { month: 'long', day: 'numeric', year: 'numeric' })
const coveredMonths = (covers: Covered) => JSON.stringify(covers.map(due => due.period_start ?? MONEY_REQUEST))

const paymentProcessing = () => new HTTPError({ statusCode: 409, message: 'The guest’s payment is processing. Wait for it, then reload the reservation and try again.' })

/** Stripe's page for an invoice that can still be paid. */
function openInvoiceUrl(invoice: Stripe.Invoice): string {
  if (invoice.status !== 'open' || !invoice.hosted_invoice_url) {
    throw new HTTPError({ statusCode: 409, message: 'This rent invoice is no longer open. Reload the reservation.' })
  }
  return invoice.hosted_invoice_url
}

export async function openStayRentInvoice(db: DbClient, env: CloudflareEnv, input: RentInvoiceInput & { periodStart: string }) {
  if (await openRequestFor(db, env, input.organizationId, input.bookingId, input.periodStart)) {
    throw new HTTPError({ statusCode: 409, message: 'This month is part of the money you already requested. Share that request from the conversation, or request money again.' })
  }
  return { pay_url: openInvoiceUrl(await rentInvoice(db, env, input)) }
}

/** The invoice covering a stay’s balance names no rent period. */
export const MONEY_REQUEST = ''

/** The stay as a request for `amountMinor` collects it: one amount for no one month, payable today. */
async function requestState(db: DbClient, organizationId: string, bookingId: string, now: Date, { amountMinor, read }: { amountMinor: number; read?: { booking: RentBooking; stay: StayMoneyFacts } }) {
  const [booking, stay] = read ? [read.booking, read.stay] : await Promise.all([rentBooking(db, organizationId, bookingId), readStayMoney(db, organizationId, bookingId)])
  if (!booking || !stay || stay.status !== 'confirmed' || isChannelManagedStay(stay) || stay.installments_json !== null) return null
  return { booking, stay, money: stayMoney(stay, stay, now), settings: rentSettings(booking.rent_settings_json),
    periods: [{ period_start: null, period_end: null, amount_minor: amountMinor, paid_minor: 0, due_on: localDateAt(now, stay.timezone) }] }
}

/**
 * The one way to pay a month, or money requested for several, through Stripe.
 * What is open for the same months is checked before Stripe's invoice is made.
 * They are then closed at Stripe, and one batch puts its row in their place.
 */
async function rentInvoice(db: DbClient, env: CloudflareEnv, input: RentInvoiceInput, authorization?: AuthorizedRent) {
  const { organizationId, bookingId, periodStart } = input
  const now = new Date()
  const [state, setup] = await Promise.all([input.periodStart === null ? requestState(db, organizationId, bookingId, now, input.request) : rentState(db, organizationId, bookingId, now), readStripeCheckoutSetup(db, organizationId, env)])
  if (!state) throw new HTTPError({ statusCode: 404, message: 'This reservation does not collect this payment in Blawby.' })
  const { stay, booking, money, settings } = state
  const periods: Array<{ period_start: string | null; period_end: string | null; amount_minor: number; paid_minor: number; due_on: string }> = state.periods
  const period = periods.find(entry => entry.period_start === periodStart)
  const today = localDateAt(now, stay.timezone)
  if (!period || period.amount_minor <= period.paid_minor || (!authorization && period.due_on > today && !input.allowFuture)) {
    throw new HTTPError({ statusCode: 409, message: 'This rent period is no longer eligible for this payment.' })
  }
  if (authorization && (settings.autopay?.session_id !== authorization.sessionId || settings.autopay.stopping_at || settings.autopay.stripe_account_id !== authorization.stripeAccount)) {
    throw new HTTPError({ statusCode: 409, message: 'This automatic payment authorization has changed.' })
  }
  if (setup.missing.length || !setup.connected?.stripe_account_id || setup.livemode === null) {
    throw new HTTPError({ statusCode: 409, message: 'Set up payments to request rent.' })
  }
  const email = booking.guest_email ?? undefined
  // The tenant's saved payment method is on the account they authorized, which a change of fee method leaves in service.
  const seller = authorization ? await servicedStripeAccount(db, organizationId, authorization.stripeAccount) : { ...setup.connected, stripe_account_id: setup.connected.stripe_account_id }
  const account = { stripeAccount: seller.stripe_account_id }
  const stripe = paymentsStripe(env, setup.livemode)
  const amount = period.amount_minor - period.paid_minor
  if (authorization && (amount !== authorization.expectedMinor || amount > authorization.maxMinor || (periodStart !== null && period.due_on !== authorization.expectedDate))) {
    throw new HTTPError({ statusCode: 409, message: 'The rent changed after this payment was authorized.' })
  }
  if (chargeableMinor(amount, stay.currency) !== amount) {
    throw new HTTPError({ statusCode: 409, message: `We can’t charge ${formatMinorAmount(amount, stay.currency, 'en')}. Record this payment when you receive it.` })
  }
  const request = input.periodStart === null ? input.request : null
  const oneTime = request?.oneTime
  const description = request?.oneTime ? `${request.covers[0]!.label} · ${booking.home_name}` : period.period_start === null || period.period_end === null ? `${money.installments ? 'Rent' : 'Balance'} · ${booking.home_name}` : `Rent · ${longDate(period.period_start)} to ${longDate(period.period_end)}`
  // A month has one invoice of its own, and a tenant's authorization one for the money requested with it.
  const own = request && !authorization ? null : await queryFirst<Payment>(db, `SELECT * FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink}
    AND json_extract(price_snapshot_json,'$.installment.period_start') IS ? ${authorization ? "AND json_extract(price_snapshot_json,'$.autopay_session_id')=?" : ''}`,
  [organizationId, bookingId, periodStart, ...(authorization ? [authorization.sessionId] : [])])
  // A request repeated under its key is the same invoice at Stripe; once the amount, the guest or the reservation has changed it is a new one.
  let id = own?.id ?? (request?.key ? await creationRequestHash([organizationId, bookingId, request.key, amount, ...(oneTime ? [oneTime] : []), ...(authorization ? [] : [today]), email, booking.guest_name, booking.version, booking.rent_settings_json, money.paid_minor]) : crypto.randomUUID())
  let invoice: Stripe.Invoice
  if (own) {
    if (own.amount !== amount) {
      throw new HTTPError({ statusCode: 409, message: 'Rent changed while the payment link was being opened. Reload the reservation.' })
    }
    const stored = JSON.parse(own.price_snapshot_json) as RentSnapshot
    invoice = await stripe.invoices.retrieve(stored.invoice_id, { expand: ['payments.data.payment.payment_intent'] }, { stripeAccount: own.stripe_account_id })
    // The card on file did not pay this month: the same invoice stays payable on Stripe's page, and paying it ends Stripe's retries.
    if (!authorization && stored.autopay_session_id && (invoice.status !== 'open' || invoice.amount_remaining <= 0 || rentInvoiceProcessing(invoice))) {
      throw new HTTPError({ statusCode: 409, message: 'This month already has a different payment request.' })
    }
  } else {
    const months = request ? coveredMonths(request.covers) : JSON.stringify([periodStart])
    const replaced = !oneTime && (request || authorization) ? await replaceableRent(db, env, organizationId, bookingId, months) : []
    const customer = authorization?.customer ?? (await stripe.customers.create({ ...(email ? { email } : {}),
      ...(booking.guest_name ? { name: booking.guest_name } : {}), metadata: { [BOOKING_KEY]: bookingId } },
    { ...account, idempotencyKey: `rent-customer:${id}` })).id
    const { fee_mode: feeMode } = seller
    const create = async () => {
      const created = await stripe.invoices.create({
        customer, currency: stay.currency.toLowerCase(), pending_invoice_items_behavior: 'exclude', description,
        ...(authorization ? { collection_method: 'charge_automatically', auto_advance: false, default_payment_method: authorization.paymentMethod }
          : { collection_method: 'send_invoice', auto_advance: false,
              // Due by the end of its day at the home: Stripe would end a request due at once the moment it is sent.
              due_date: localDateTimeToInstant(addLocalDays(period.due_on > today ? period.due_on : today, 1), '00:00', stay.timezone, 'compatible').getTime() / 1000 - 1 }),
        metadata: { [BOOKING_KEY]: bookingId, blawby_payment_id: id, blawby_rent_link: '1',
          ...(period.period_start === null || period.period_end === null ? {} : { blawby_period_start: period.period_start, blawby_period_end: period.period_end }) },
      }, { ...account, idempotencyKey: `rent-invoice:${id}` })
      await stripe.invoiceItems.create({ invoice: created.id, customer, currency: stay.currency.toLowerCase(), amount, description },
        { ...account, idempotencyKey: `rent-item:${id}` })
      return paymentFeeMode({ fee_mode: feeMode }) === 'standard' ? setInvoiceApplicationFee(stripe, created.id, account.stripeAccount) : stripe.invoices.retrieve(created.id, {}, account)
    }
    invoice = await create()
    // Stripe answers the key of a request that could not be saved with the invoice voided then: the next attempt is named after it.
    while (invoice.status === 'void') {
      id = await creationRequestHash([id, invoice.id])
      invoice = await create()
    }
    if (!authorization && invoice.status === 'draft') invoice = await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: false }, account)
    const snapshot = JSON.stringify({ fee_mode: feeMode, fee_terms_version: seller.fee_terms_version, rent_link: true, ...(authorization ? { autopay_session_id: authorization.sessionId } : {}), title: description,
      installment: { period_start: periodStart, period_end: period.period_end }, ...(request ? { request: { key: request.key, covers: request.covers, ...(oneTime ? { one_time_category: oneTime.category, note: oneTime.note } : {}) } } : {}), invoice_id: invoice.id })
    const stamp = now.toISOString()
    const queries: BatchQuery[] = [
      receiptsAre(organizationId, bookingId, money.payments),
      { query: `INSERT INTO payments (id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,location_id,currency,amount,price_snapshot_json,created_at,updated_at)
         SELECT ?,?,?,?,?,'booking',?,?,?,?,?,?,?
         WHERE ${oneTime ? '1' : `NOT EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentForMonths})`}
         AND EXISTS (SELECT 1 FROM bookings WHERE organization_id=? AND id=? AND version=? AND status='confirmed' AND rent_settings_json IS ${request?.withdraw ? "json_remove(?, '$.autopay')" : '?'})
         AND ? = (SELECT coalesce(sum(captured_amount-refunded_amount),0) FROM payments WHERE organization_id=? AND subject_type='booking' AND subject_id=? AND ${RENT_LEDGER_PAYMENT_SQL})`,
        params: [id, organizationId, booking.user_id, account.stripeAccount, Number(setup.livemode), bookingId, booking.location_id, stay.currency, amount, snapshot, stamp, stamp,
          ...oneTime ? [] : [organizationId, bookingId, months], organizationId, bookingId, booking.version, booking.rent_settings_json,
          money.online_payments.reduce((sum, entry) => sum + entry.captured_minor - entry.refunded_minor, 0), organizationId, bookingId] },
      mustExist('SELECT 1 FROM payments WHERE id=?', [id]),
    ]
    const { id: invoiceId, status } = invoice
    const url = authorization ? null : openInvoiceUrl(invoice)
    await replacePayPage({
      commit: async () => { await (request?.commit && url ? request.commit(url, queries) : executeBatch(db, queries, { operation: 'Open rent payment' })) },
      committed: { query: 'SELECT 1 FROM payments WHERE id=?', params: [id] }, db,
      undo: () => status === 'draft' ? stripe.invoices.del(invoiceId, {}, account) : stripe.invoices.voidInvoice(invoiceId, {}, account),
      retire: async () => {
        for (const open of replaced) await closeReplacedRent(db, env, organizationId, open)
        await request?.withdraw?.()
      },
    })
  }
  if (authorization) {
    if (invoice.status === 'draft' && !invoice.auto_advance) {
      const dueAt = Math.floor(rentChargedAt(period.due_on, stay.timezone) / 1000)
      // Money requested with the authorization is collected now; a later month on its own date.
      invoice = periodStart === null || dueAt * 1000 <= now.getTime()
        ? await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: true }, { ...account, idempotencyKey: `rent-collect:${id}` })
        : await stripe.invoices.update(invoice.id, { auto_advance: true, automatically_finalizes_at: dueAt },
          { ...account, idempotencyKey: `rent-schedule:${id}` })
    }
    return invoice
  }
  return invoice
}

/**
 * Puts a new page to pay on in the place of the old ones: each is closed and forgotten first, then the new one is saved.
 * When the guest has paid an old one meanwhile, nothing is saved and its row stays for Stripe's payment to land on.
 * A message that was saved but not delivered is still the way to pay, so the new page stands and its failure is reported.
 */
async function replacePayPage({ db, commit, committed, undo, retire }: { db: DbClient; commit: () => Promise<void>; committed: BatchQuery; undo?: () => Promise<unknown>; retire: () => Promise<void> }) {
  try {
    await retire()
    await commit()
  } catch (error) {
    const failure = rentChanged(error)
    try {
      if (!await queryFirst(db, committed.query, committed.params)) await undo?.()
    } catch (undoError) {
      // What stopped the request is what the host reads; the new page that could not be closed goes with it to the error log.
      if (!(failure instanceof Error)) throw new AggregateError([failure, undoError], 'The new payment page could not be closed', { cause: undoError })
      failure.cause = new AggregateError([failure.cause, undoError].filter(Boolean), 'The new payment page could not be closed')
    }
    throw failure
  }
}

/** Stops its batch, so nothing of it is written, unless `query` finds a row. */
const mustExist = (query: string, params: unknown[]): BatchQuery => ({ query: `SELECT CASE WHEN EXISTS (${query}) THEN 1 ELSE json_extract('{}', 'RENT_PAYMENT_CHANGED') END`, params })

const rentChanged = (error: unknown) => receiptsChanged(error) || (error instanceof Error && error.message.includes('RENT_PAYMENT_CHANGED'))
  ? new HTTPError({ statusCode: 409, message: 'Rent changed while the payment link was being opened. Reload the reservation.', cause: error }) : error

function rentInvoiceProcessing(invoice: Stripe.Invoice) {
  return invoice.payments?.data.some(({ payment }) => typeof payment.payment_intent === 'object'
    && ['processing', 'requires_capture', 'succeeded'].includes(payment.payment_intent?.status ?? ''))
}

/**
 * The money already requested that pays toward this month: its page while it
 * can be paid, `settling` once the guest has paid or authorized it, or
 * `closed` when its invoice was closed in Stripe's own dashboard.
 */
async function openRequestFor(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, periodStart: string): Promise<{ pay_url: string; requested_minor: number } | 'settling' | 'closed' | null> {
  const row = await queryFirst<Payment>(db, `SELECT * FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentForMonths}
    AND json_extract(price_snapshot_json,'$.installment.period_start') IS NULL`, [organizationId, bookingId, JSON.stringify([periodStart])])
  if (row) {
    const { invoice_id: invoiceId } = JSON.parse(row.price_snapshot_json) as RentSnapshot
    const invoice = await paymentsStripe(env, Boolean(row.livemode)).invoices.retrieve(invoiceId, { expand: ['payments.data.payment.payment_intent'] }, { stripeAccount: row.stripe_account_id })
    if (invoice.status === 'paid' || rentInvoiceProcessing(invoice)) return 'settling'
    return invoice.status === 'open' && invoice.hosted_invoice_url ? { pay_url: invoice.hosted_invoice_url, requested_minor: row.amount } : 'closed'
  }
  const booking = await rentBooking(db, organizationId, bookingId)
  const autopay = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (!autopay?.requested_minor || autopay.activated_at || !autopay.requested_covers?.some(due => due.period_start === periodStart)) return null
  const session = await paymentsStripe(env, autopay.livemode).checkout.sessions.retrieve(autopay.session_id, {}, { stripeAccount: autopay.stripe_account_id })
  if (session.status === 'complete') return 'settling'
  return session.status === 'open' && session.url ? { pay_url: session.url, requested_minor: autopay.requested_minor } : null
}

export async function rentReminderPayment(db: DbClient, env: CloudflareEnv, input: RentInvoiceInput & { periodStart: string; expectedMinor: number; currency: CurrencyCode; /** Whether Stripe collects this month without a request for it. */ collected: boolean }): Promise<{ amount_minor: number; pay_url?: string; scheduled_at?: number; requested_minor?: number } | null> {
  const fail = (message: string): never => {
    throw new HTTPError({ statusCode: 409, message, data: { code: 'SCHEDULED_MESSAGE_DELIVERY_FAILED', field: 'invoice' } })
  }
  const requested = await openRequestFor(db, env, input.organizationId, input.bookingId, input.periodStart)
  if (requested === 'closed') return fail('Stripe closed the invoice for the money you requested. Request money again.')
  if (requested) return requested === 'settling' ? null : { ...requested, amount_minor: input.expectedMinor }
  if (!input.collected) return { amount_minor: input.expectedMinor }
  const payment = await queryFirst<Pick<Payment, 'price_snapshot_json' | 'stripe_account_id' | 'livemode'>>(db, `SELECT price_snapshot_json,stripe_account_id,livemode FROM payments
    WHERE organization_id=? AND subject_id=? AND ${openRentLink} AND json_extract(price_snapshot_json,'$.installment.period_start')=?`,
  [input.organizationId, input.bookingId, input.periodStart])
  const stored = payment ? JSON.parse(payment.price_snapshot_json) as { invoice_id?: string; autopay_session_id?: string } : null
  let invoice: Stripe.Invoice | null = payment && stored?.invoice_id
    ? await paymentsStripe(env, Boolean(payment.livemode)).invoices.retrieve(stored.invoice_id, { expand: ['payments.data.payment.payment_intent'] }, { stripeAccount: payment.stripe_account_id })
    : null
  if (invoice?.status === 'paid' || (invoice && rentInvoiceProcessing(invoice))) return null
  if (invoice?.status === 'uncollectible' || invoice?.status === 'void') {
    return fail('Stripe closed the rent invoice while this rent period still has a balance. Review the invoice before resending.')
  }
  if (invoice?.collection_method === 'charge_automatically' && invoice.auto_advance) {
    const time = invoice.status === 'draft' ? invoice.automatically_finalizes_at : invoice.next_payment_attempt
    const amount = invoice.status === 'draft' ? invoice.total : invoice.amount_remaining
    if (amount !== input.expectedMinor) return fail('Stripe’s invoice balance differs from the rent ledger. Review the payment before resending.')
    if (time && time > Date.now() / 1000) return { scheduled_at: time, amount_minor: amount }
    if (time || invoice.status === 'draft' || !invoice.attempted) return fail('Stripe has not reported a future charge or a completed attempt for this rent invoice. Check the invoice before resending.')
  }
  if (!invoice || invoice.status === 'draft') {
    if (stored?.autopay_session_id) return fail('The automatic rent invoice is not ready. Review the payment before resending.')
    // Less than Stripe charges is asked for without a link.
    if (chargeableMinor(input.expectedMinor, input.currency) !== input.expectedMinor) return { amount_minor: input.expectedMinor }
    invoice = await rentInvoice(db, env, { ...input, allowFuture: true })
  }
  if (invoice.status === 'paid' || rentInvoiceProcessing(invoice)) return null
  if (invoice.status !== 'open' || !invoice.hosted_invoice_url) return fail('Stripe has no open payment link for this rent period. Review the invoice before resending.')
  if (invoice.amount_remaining !== input.expectedMinor) return fail('Stripe’s invoice balance differs from the rent ledger. Review the payment before resending.')
  return { pay_url: invoice.hosted_invoice_url, amount_minor: invoice.amount_remaining }
}

type OpenRentRow = Pick<Payment, 'id' | 'livemode' | 'stripe_account_id' | 'price_snapshot_json'>

const openRentRows = (db: DbClient, organizationId: string, bookingId: string, periodStart: string | string[] | null, includeExpenses: boolean, sessionId: string | null = null) =>
  queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
     WHERE organization_id=? AND subject_id=? AND ${periodStart !== null ? openRentForMonths : includeExpenses ? openInvoice : openRentLink}
       AND (? IS NULL OR json_extract(price_snapshot_json, '$.autopay_session_id')=?)
     ORDER BY json_extract(price_snapshot_json, '$.installment.period_start') DESC`,
  [organizationId, bookingId, ...periodStart === null ? [] : [JSON.stringify([periodStart].flat())], sessionId, sessionId])

/** Closes the payable invoices of a stay, or those of one autopay authorization when it stops. */
export async function voidStayRentInvoices(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, bookingId: string, periodStart: string | string[] | null, sessionId: string | null = null, includeExpenses = false) {
  const rows = await openRentRows(db, organizationId, bookingId, periodStart, includeExpenses, sessionId)
  if (sessionId === null) return closeReplacedRents(db, env, organizationId, await openRentAtStripe(env, rows))
  for (const entry of await Promise.all(rows.map(row => rentAtStripe(env, row)))) {
    if (!entry.settling) await closeReplacedRent(db, env, organizationId, entry)
    // A payment under way finishes, and its row waits for that payment's event. Should it fail, Stripe does not charge again.
    else if (entry.invoice.status === 'open' && entry.invoice.auto_advance) {
      await paymentsStripe(env, Boolean(entry.row.livemode)).invoices.update(entry.invoice.id, { auto_advance: false }, { stripeAccount: entry.row.stripe_account_id })
    }
  }
}

/** The open invoices a change to a stay closes, every one or those of some months. Refused, with nothing changed, while the guest is paying any of them. */
export async function openStayRent(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, bookingId: string, periodStart: string[] | null = null, includeExpenses = true): Promise<OpenRent[]> {
  return openRentAtStripe(env, await openRentRows(db, organizationId, bookingId, periodStart, includeExpenses))
}

/** A one-time request the tenant has not paid. `close` ends it at Stripe; `removed` takes its row in the batch that says why. */
export async function openOneTimeRequest(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, paymentId: string) {
  const row = await queryFirst<OpenRentRow & { amount: number }>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json, amount FROM payments
    WHERE organization_id=? AND subject_id=? AND id=? AND ${openInvoice}`, [organizationId, bookingId, paymentId])
  const request = row ? (JSON.parse(row.price_snapshot_json) as RentSnapshot).request : undefined
  if (!row || !request?.one_time_category) return null
  return {
    amount_minor: row.amount, one_time_category: request.one_time_category, note: request.note ?? null,
    close: async () => { for (const entry of await openRentAtStripe(env, [row])) await retireReplacedRent(env, entry) },
    removed: [
      mustExist('SELECT 1 FROM payments WHERE id=? AND organization_id=? AND captured_amount=0', [row.id, organizationId]),
      { query: 'DELETE FROM payments WHERE id=? AND organization_id=?', params: [row.id, organizationId] },
    ] satisfies BatchQuery[],
  }
}

/** An invoice Stripe has closed can no longer be paid, so its row goes at once. */
const forgetRent = (db: DbClient, organizationId: string, payment: OpenRentRow) =>
  execute(db, 'DELETE FROM payments WHERE id=? AND organization_id=? AND captured_amount=0', [payment.id, organizationId])

export type OpenRent = { row: OpenRentRow; invoice: Stripe.Invoice }

async function rentAtStripe(env: Parameters<typeof paymentsStripe>[0], row: OpenRentRow): Promise<OpenRent & { settling: boolean }> {
  const { invoice_id: invoiceId } = JSON.parse(row.price_snapshot_json) as RentSnapshot
  const invoice = await paymentsStripe(env, Boolean(row.livemode)).invoices.retrieve(invoiceId, { expand: ['payments.data.payment.payment_intent'] }, { stripeAccount: row.stripe_account_id })
  return { row, invoice, settling: invoice.status === 'paid' || Boolean(rentInvoiceProcessing(invoice)) }
}

/** What is open for these months, for the page that replaces it. Refused, with nothing changed, while the guest is paying any of it. */
async function replaceableRent(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, months: string): Promise<OpenRent[]> {
  return openRentAtStripe(env, await queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
    WHERE organization_id=? AND subject_id=? AND ${openRentForMonths} ORDER BY created_at, id`, [organizationId, bookingId, months]))
}

/** Each invoice as it stands at Stripe. Voiding one with a payment under way would not stop that payment, so the guest would pay twice. */
async function openRentAtStripe(env: Parameters<typeof paymentsStripe>[0], rows: OpenRentRow[]): Promise<OpenRent[]> {
  const open = await Promise.all(rows.map(row => rentAtStripe(env, row)))
  if (open.some(entry => entry.settling)) throw paymentProcessing()
  return open
}

/** Runs what Stripe must follow once a change is saved. What it could not close keeps its row, which the stay's payments show with its cancel action. */
export async function followSavedChange<T>(follow: () => Promise<T>): Promise<T> {
  try {
    return await follow()
  } catch (error) {
    throw new HTTPError({ statusCode: 409, message: 'Your change was saved, but an earlier payment is still open at Stripe. Reload the reservation, then cancel it from this stay’s payments.', data: { code: 'PAYMENT_STILL_OPEN', field: 'payment_id', committed: true }, cause: error })
  }
}

export async function closeReplacedRents(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, replaced: OpenRent[]) {
  for (const open of replaced) await closeReplacedRent(db, env, organizationId, open)
}

async function closeReplacedRent(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, { row, invoice }: OpenRent) {
  await retireReplacedRent(env, { row, invoice })
  await forgetRent(db, organizationId, row)
}

async function retireReplacedRent(env: Parameters<typeof paymentsStripe>[0], { row, invoice }: OpenRent) {
  const { invoices } = paymentsStripe(env, Boolean(row.livemode))
  const account = { stripeAccount: row.stripe_account_id }
  try {
    if (invoice.status === 'draft') await invoices.del(invoice.id, {}, account)
    else if (invoice.status !== 'void') await invoices.voidInvoice(invoice.id, {}, account)
  } catch (error) {
    if (!(await rentAtStripe(env, row)).settling) throw error
    const { request, installment: { period_start: start, period_end: end } } = JSON.parse(row.price_snapshot_json) as RentSnapshot
    const paid = request?.covers.map(due => due.label) ?? (start && end ? [rentLabel(start, end)] : [])
    throw new HTTPError({ statusCode: 409, message: `The guest has just paid: ${paid.join(', ')}. No new request was sent.`, cause: error })
  }
}

/** Closes a page for authorizing payments, then forgets it. One the tenant completed meanwhile is about to take effect. */
async function closeEnrollment(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, autopay: NonNullable<RentSettings['autopay']>, session: Stripe.Checkout.Session | null) {
  if (session?.status === 'open') {
    try {
      await paymentsStripe(env, autopay.livemode).checkout.sessions.expire(session.id, {}, { stripeAccount: autopay.stripe_account_id })
    } catch (error) {
      await pendingEnrollment(env, autopay)
      throw error
    }
  }
  await forgetEnrollment(db, organizationId, bookingId, autopay.session_id)
}
const forgetEnrollment = (db: DbClient, organizationId: string, bookingId: string, sessionId: string) =>
  execute(db, "UPDATE bookings SET rent_settings_json=json_remove(rent_settings_json,'$.autopay') WHERE organization_id=? AND id=? AND json_extract(rent_settings_json,'$.autopay.session_id')=?", [organizationId, bookingId, sessionId])

export function rentInvoicesClosed(organizationId: string, bookingId: string, periodStart: string | string[] | null, includeExpenses = false, replaced: OpenRent[] = []): BatchQuery {
  const months = periodStart === null ? [] : [JSON.stringify([periodStart].flat())]
  return {
    query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=?
      AND ${months.length ? openRentForMonths : includeExpenses ? openInvoice : openRentLink}
      AND id NOT IN (SELECT old.value FROM json_each(?) old))
      THEN json_extract('{}', 'RENT_PAYMENT_CHANGED') ELSE 1 END`,
    params: [organizationId, bookingId, ...months, JSON.stringify(replaced.map(({ row }) => row.id))],
  }
}

type Plan = { installments: StayInstallment[]; title: string; timezone: string; tax_code: string | null; tax_behavior: string; automatic_tax: boolean }

function checkoutPlan(payment: Payment): Plan | null {
  const snapshot = JSON.parse(payment.price_snapshot_json) as Record<string, unknown>
  if (!isStayInstallments(snapshot.installments) || !snapshot.installments) return null
  const stay = snapshot.stay as { timezone?: unknown } | undefined
  const price = snapshot.price as { tax_behavior?: unknown } | undefined
  if (typeof stay?.timezone !== 'string' || typeof snapshot.title !== 'string' || typeof price?.tax_behavior !== 'string' || typeof snapshot.automatic_tax !== 'boolean') {
    throw new Error(`Monthly stay payment ${payment.id} has no frozen stay terms`)
  }
  return { installments: snapshot.installments, title: snapshot.title, timezone: stay.timezone, tax_code: typeof snapshot.tax_code === 'string' ? snapshot.tax_code : null, tax_behavior: price.tax_behavior, automatic_tax: snapshot.automatic_tax }
}

async function buyerCustomer(db: DbClient, payment: Payment): Promise<string> {
  const row = await queryFirst<{ stripe_customer_id: string }>(db, 'SELECT stripe_customer_id FROM stripe_connected_customers WHERE user_id = ? AND stripe_account_id = ? AND livemode = ?',
    [payment.buyer_user_id, payment.stripe_account_id, payment.livemode])
  if (!row) throw new Error(`Monthly stay payment ${payment.id} has no guest Customer at the business`)
  return row.stripe_customer_id
}

/** Configure the draft from Stripe's collectible amount before allowing it to advance. */
export async function setInvoiceApplicationFee(stripe: Stripe, invoiceId: string, stripeAccount: string, finalizeAt?: number) {
  const account = { stripeAccount }
  const invoice = await stripe.invoices.retrieve(invoiceId, {}, account)
  if (invoice.status !== 'draft') return invoice
  if (invoice.automatic_tax.enabled) throw new Error('A Stripe Tax invoice must finalize before its payment fee is calculated')
  return stripe.invoices.update(invoiceId, {
    application_fee_amount: paymentApplicationFee('standard', invoice.amount_due),
    ...(finalizeAt === undefined ? {} : { auto_advance: true, automatically_finalizes_at: finalizeAt }),
  }, account)
}

export const STAY_INVOICE_COLLECT_AT = 'blawby_collect_at'

const taxedStandardInstallmentsSql = `p.subject_type='booking' AND p.captured_amount>0
  AND json_extract(p.price_snapshot_json,'$.fee_mode')='standard'
  AND json_extract(p.price_snapshot_json,'$.automatic_tax')=1
  AND EXISTS (
    SELECT 1 FROM json_each(p.price_snapshot_json,'$.installments') AS periods
    WHERE periods.key > 0 AND NOT EXISTS (
      SELECT 1 FROM payments collected
      WHERE collected.organization_id=p.organization_id AND collected.subject_id=p.subject_id
        AND collected.subject_type='booking' AND collected.captured_amount>0
        AND json_extract(collected.price_snapshot_json,'$.checkout_payment_id')=p.id
        AND json_extract(collected.price_snapshot_json,'$.installment.period_start')=json_extract(periods.value,'$.period_start')
    )
  )`

export const taxedStandardInstallmentBusinessesSql = `SELECT p.organization_id
  FROM payments p JOIN bookings b ON b.id=p.subject_id AND b.organization_id=p.organization_id
  WHERE b.status='confirmed' AND ${taxedStandardInstallmentsSql}`

function revisionSource(invoice: Stripe.Invoice): string | null {
  const source = invoice.from_invoice?.invoice
  return typeof source === 'string' ? source : source?.id ?? null
}

/** Finalize for Stripe Tax, then let Stripe revise the invoice and collect it with the known fee. */
async function releaseTaxedInvoice(stripe: Stripe, invoice: Stripe.Invoice, stripeAccount: string, draftRevision?: Stripe.Invoice) {
  if (invoice.auto_advance || (invoice.status !== 'draft' && invoice.status !== 'open')) return
  const account = { stripeAccount }
  if (!invoice.lines.data.length) throw new Error(`Stripe invoice ${invoice.id} has no installment line`)
  const source = revisionSource(invoice)
  const finalized = source
    ? await stripe.invoices.retrieve(source, {}, account)
    : invoice.status === 'draft'
      ? await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: false }, account)
      : invoice
  if (!source && finalized.status === 'paid' && finalized.amount_due === 0) return
  if (finalized.automatic_tax.status !== 'complete' || finalized.amount_paid !== 0 || !finalized.default_payment_method ||
      (finalized.status !== 'open' && !(source && finalized.status === 'void'))) {
    throw new Error(`Stripe could not finalize taxes and prepare collection for invoice ${finalized.id}`)
  }
  const revision = source ? invoice : draftRevision ?? await stripe.invoices.create({
    from_invoice: { invoice: finalized.id, action: 'revision' },
  }, { ...account, idempotencyKey: `stay-tax-revision:${finalized.id}` })
  if (revisionSource(revision) !== finalized.id || revision.livemode !== finalized.livemode) throw new Error('Stripe returned a revision for a different invoice')
  if (revision.status === 'paid' || revision.auto_advance) return
  const card = typeof finalized.default_payment_method === 'string' ? finalized.default_payment_method : finalized.default_payment_method.id
  if (revision.status === 'draft') {
    await stripe.invoices.update(revision.id, {
      application_fee_amount: paymentApplicationFee('standard', finalized.amount_due),
      default_payment_method: card,
      auto_advance: false,
    }, { ...account, idempotencyKey: `stay-tax-fee:${revision.id}` })
  }
  const ready = revision.status === 'draft'
    ? await stripe.invoices.finalizeInvoice(revision.id, { auto_advance: false }, { ...account, idempotencyKey: `stay-tax-finalize:${revision.id}` })
    : revision
  if (ready.status !== 'open' || ready.automatic_tax.status !== 'complete' || ready.currency !== finalized.currency ||
      ready.amount_due !== finalized.amount_due || ready.amount_remaining !== ready.amount_due) {
    throw new Error(`Stripe revised invoice ${ready.id} did not retain the finalized payment total`)
  }
  await stripe.invoices.update(ready.id, { auto_advance: true }, { ...account, idempotencyKey: `stay-tax-collect:${ready.id}` })
}

/** Reuse the business checkout alarm. Scheduled dates and payment attempts belong to Stripe invoices. */
export async function dispatchTaxedStandardInstallments(env: CloudflareEnv, organizationId: string, now: number): Promise<number | null> {
  const rows = await queryAllPages<Payment>(env.DB, `SELECT p.* FROM payments p
    JOIN bookings b ON b.id=p.subject_id AND b.organization_id=p.organization_id
    WHERE p.organization_id=? AND b.status='confirmed' AND ${taxedStandardInstallmentsSql}
    ORDER BY p.id`, [organizationId])
  let next: number | null = null
  const failures: unknown[] = []
  for (const payment of rows) {
    const stripe = paymentsStripe(env, Boolean(payment.livemode))
    const account = { stripeAccount: payment.stripe_account_id }
    const customer = await buyerCustomer(env.DB, payment)
    const invoices: Stripe.Invoice[] = []
    for (const status of ['draft', 'open'] as const) {
      for await (const invoice of stripe.invoices.list({ customer, status, limit: 100 }, account)) {
        if (invoice.metadata?.blawby_payment_id === payment.id && invoice.metadata[BOOKING_KEY] === payment.subject_id) invoices.push(invoice)
      }
    }
    const revisions = new Map(invoices.flatMap(invoice => {
      const source = revisionSource(invoice)
      return source ? [[source, invoice] as const] : []
    }))
    for (const invoice of invoices) {
      const source = revisionSource(invoice)
      if (invoice.auto_advance || (source && invoices.some(entry => entry.id === source))) continue
      const at = Number(invoice.metadata?.[STAY_INVOICE_COLLECT_AT])
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error(`Stripe invoice ${invoice.id} has no valid collection date`)
      if (at > now) next = next === null ? at : Math.min(next, at)
      else {
        try {
          await releaseTaxedInvoice(stripe, invoice, payment.stripe_account_id, revisions.get(invoice.id))
        } catch (error) {
          failures.push(error)
        }
      }
    }
  }
  if (failures.length) {
    const message = 'Stripe installment collection could not start'
    if (next === null) throw new AggregateError(failures, message)
    throw new BusinessWakeFailure(failures, message, next)
  }
  return next
}

/** After the first month settles: one draft invoice per later month, on the guest's saved card. Idempotent per month. */
export async function scheduleStayInstallments(env: CloudflareEnv, payment: Payment, bookingId: string): Promise<void> {
  const plan = checkoutPlan(payment)
  if (!plan) return
  const standard = paymentFeeMode(JSON.parse(payment.price_snapshot_json)) === 'standard'
  const afterTax = standard && plan.automatic_tax
  // A stay cancelled before its months were scheduled gets none.
  const booking = await queryFirst<{ status: string }>(env.DB, 'SELECT status FROM bookings WHERE organization_id = ? AND id = ?', [payment.organization_id, bookingId])
  if (!booking) throw new Error(`Monthly stay ${bookingId} was not found`)
  if (booking.status === 'cancelled') return
  const stripe = paymentsStripe(env, Boolean(payment.livemode))
  const account = { stripeAccount: payment.stripe_account_id }
  const customer = await buyerCustomer(env.DB, payment)
  if (!payment.stripe_payment_intent_id) throw new Error(`Monthly stay payment ${payment.id} has no PaymentIntent`)
  const intent = await stripe.paymentIntents.retrieve(payment.stripe_payment_intent_id, {}, account)
  const card = typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id
  if (!card) throw new Error(`Monthly stay payment ${payment.id} saved no card`)
  for (const period of plan.installments.slice(1)) {
    const dueAt = localDateTimeToInstant(period.period_start, '09:00', plan.timezone, 'compatible').getTime()
    const finalizeAt = Math.floor(dueAt / 1000)
    const metadata = { [BOOKING_KEY]: bookingId, blawby_payment_id: payment.id, blawby_period_start: period.period_start, blawby_period_end: period.period_end,
      ...(afterTax ? { [STAY_INVOICE_COLLECT_AT]: String(dueAt) } : {}) }
    const description = `${plan.title}, ${period.period_start} to ${period.period_end}`
    const invoice = await stripe.invoices.create({
      customer, currency: payment.currency.toLowerCase(), collection_method: 'charge_automatically', auto_advance: !standard,
      // Due on the period's first day, in the home's own clock.
      ...(standard ? {} : { automatically_finalizes_at: finalizeAt }),
      default_payment_method: card, pending_invoice_items_behavior: 'exclude', automatic_tax: { enabled: plan.automatic_tax },
      description, metadata,
    }, { ...account, idempotencyKey: `stay-installment:${bookingId}:${period.period_start}` })
    await stripe.invoiceItems.create({
      customer, invoice: invoice.id, amount: period.amount_minor, currency: payment.currency.toLowerCase(), description, metadata,
      ...(plan.tax_behavior === 'unspecified' ? {} : { tax_behavior: plan.tax_behavior as 'inclusive' | 'exclusive' }),
      ...(plan.tax_code ? { tax_code: plan.tax_code } : {}),
    }, { ...account, idempotencyKey: `stay-installment-item:${bookingId}:${period.period_start}` })
    if (afterTax) await publishEvent(env, { type: 'business.wake', organization_id: payment.organization_id, kind: 'checkout', due_at: dueAt })
    else if (standard) await setInvoiceApplicationFee(stripe, invoice.id, payment.stripe_account_id, finalizeAt)
  }
  // A cancellation that committed while these were created removed only what existed then.
  const after = await queryFirst<{ status: string }>(env.DB, 'SELECT status FROM bookings WHERE organization_id = ? AND id = ?', [payment.organization_id, bookingId])
  if (after?.status === 'cancelled') await cancelStayInstallments(env, payment, bookingId)
}

/** A month Stripe collected: the stay's payment for that period, counted once as captured volume, as a checkout capture is. */
export async function recordInstallmentPayment(db: DbClient, stripe: Stripe, env: CloudflareEnv, organizationId: string, invoice: Stripe.Invoice, stripeAccount: string): Promise<void> {
  const bookingId = invoice.metadata?.[BOOKING_KEY]
  if (!bookingId) throw new Error(`Invoice ${invoice.id} names no stay`)
  const first = await queryFirst<Payment>(db, "SELECT * FROM payments WHERE id = ? AND organization_id = ? AND subject_type = 'booking' AND subject_id = ?", [invoice.metadata?.blawby_payment_id, organizationId, bookingId])
  if (!first || first.stripe_account_id !== stripeAccount || Boolean(first.livemode) !== invoice.livemode) throw new Error(`Invoice ${invoice.id} names no payment of its stay`)
  if (invoice.metadata?.[STAY_INVOICE_COLLECT_AT] && invoice.amount_due === 0 && invoice.amount_paid === 0) return
  const periodStart = invoice.metadata?.blawby_period_start ?? null
  const stay = await readStayMoney(db, organizationId, bookingId)
  if (!stay) throw new Error(`Invoice ${invoice.id} names no stay of its business`)
  const firstSnapshot = JSON.parse(first.price_snapshot_json) as Record<string, unknown>
  const rentLink = invoice.metadata?.blawby_rent_link === '1'
  if (rentLink && (firstSnapshot.invoice_id !== invoice.id || invoice.amount_paid !== first.amount)) {
    throw new Error(`Rent invoice ${invoice.id} does not match its payment request`)
  }
  const oneTime = (firstSnapshot.request as RentSnapshot['request'])?.one_time_category
  await recordPaidInvoice(db, stripe, env, invoice, {
    organizationId, stripeAccount, livemode: first.livemode, subjectType: 'booking', subjectId: bookingId, buyerUserId: first.buyer_user_id, locationId: first.location_id, currency: first.currency,
    snapshot: { title: invoice.description, fee_mode: paymentFeeMode(firstSnapshot), fee_terms_version: firstSnapshot.fee_terms_version, ...(!rentLink ? { checkout_payment_id: first.id } : { rent_link: true, autopay_session_id: firstSnapshot.autopay_session_id, request: firstSnapshot.request }), installment: { period_start: periodStart, period_end: invoice.metadata?.blawby_period_end } },
    ...(rentLink ? { pendingPaymentId: first.id } : {}),
  }, (_paymentId, applied) => oneTime ? [] : [receiptsAre(organizationId, bookingId, JSON.parse(stay.offline_payments_json)), ...stayMoneyTaskQueries(organizationId, {
    // The month this invoice paid is paid on Today, once, with the payment that records it.
    ...stay, online_payments_json: JSON.stringify([...JSON.parse(stay.online_payments_json) as unknown[], { period_start: periodStart, requested: rentLink && periodStart === null, captured_minor: invoice.amount_paid, refunded_minor: 0 }]),
  }, new Date().toISOString(), { query: `EXISTS (${applied.query})`, params: applied.params })])
  // The later months a request paid toward are charged for what they still owe, where the tenant authorized it.
  if (rentLink && !oneTime && periodStart === null) await refreshRentAutopay(db, env, organizationId, bookingId, null)
}

/**
 * An invoice Stripe collected on the business's account, recorded as one
 * payment of its subject and counted once as captured volume, as a checkout
 * capture is. A redelivered event finds the row it saved and publishes again.
 * `following` joins the insert's batch and runs only when the row is new.
 */
export async function recordPaidInvoice(db: DbClient, stripe: Stripe, env: CloudflareEnv, invoice: Stripe.Invoice, subject: {
  organizationId: string; stripeAccount: string; livemode: number; subjectType: 'booking' | 'membership'; subjectId: string
  buyerUserId: string | null; locationId: string | null; currency: string; snapshot: Record<string, unknown>; pendingPaymentId?: string
}, following: (paymentId: string, applied: BatchQuery) => BatchQuery[] = () => []): Promise<string> {
  const { organizationId, stripeAccount } = subject
  const paid = invoice.payments?.data.find(entry => entry.status === 'paid')
  const intentId = typeof paid?.payment.payment_intent === 'string' ? paid.payment.payment_intent : paid?.payment.payment_intent?.id
  if (!intentId) throw new Error(`Paid invoice ${invoice.id} has no PaymentIntent`)
  // Stripe expands at most four levels, so the charge is read with its PaymentIntent.
  const intent = await stripe.paymentIntents.retrieve(intentId, { expand: ['latest_charge.balance_transaction'] }, { stripeAccount })
  const charge = intent.latest_charge
  if (!charge || typeof charge === 'string' || charge.amount_captured !== invoice.amount_paid) throw new Error(`Paid invoice ${invoice.id} has no matching charge`)
  if (invoice.currency.toUpperCase() !== subject.currency) throw new Error(`Paid invoice ${invoice.id} is in another currency than its ${subject.subjectType}`)
  const now = new Date().toISOString()
  const paidAt = new Date((invoice.status_transitions.paid_at ?? charge.created) * 1000).toISOString()
  const feeMode = paymentFeeMode(subject.snapshot)
  if ((charge.application_fee_amount ?? 0) !== paymentApplicationFee(feeMode, invoice.amount_paid)) throw new Error(`Paid invoice ${invoice.id} has an incorrect application fee`)
  const billingFx = feeMode === 'separate' ? await quotePaymentsBillingFx(stripe, subject.currency as Parameters<typeof quotePaymentsBillingFx>[1]) : undefined
  const id = subject.pendingPaymentId ?? crypto.randomUUID()
  const tax = (invoice.total_taxes ?? []).reduce((sum, entry) => sum + entry.amount, 0)
  const snapshot = { ...subject.snapshot, invoice_id: invoice.id, ...(subject.subjectType === 'booking' ? {
    rent_sent_at: charge.created,
    rent_available_on: typeof charge.balance_transaction === 'object' ? charge.balance_transaction?.available_on : undefined,
  } : {}), billing_fx: billingFx }
  const insert = subject.pendingPaymentId ? {
    query: `UPDATE payments SET price_snapshot_json=?, capture_balance_json=COALESCE(?,capture_balance_json), tax_amount=?, captured_amount=?, stripe_payment_intent_id=?, stripe_charge_id=?, receipt_url=?, created_at=?, updated_at=?
      WHERE id=? AND organization_id=? AND captured_amount=0`,
    params: [JSON.stringify(snapshot), captureBalanceJson(charge), tax, invoice.amount_paid, intent.id, charge.id, charge.receipt_url, paidAt, now, id, organizationId],
  } : { query: `INSERT INTO payments (id, organization_id, buyer_user_id, stripe_account_id, livemode, subject_type, subject_id, location_id, currency, amount, price_snapshot_json,
      capture_balance_json, tax_amount, captured_amount, stripe_payment_intent_id, stripe_charge_id, receipt_url, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (stripe_account_id, livemode, stripe_payment_intent_id) DO NOTHING`,
    params: [id, organizationId, subject.buyerUserId, stripeAccount, subject.livemode, subject.subjectType, subject.subjectId, subject.locationId, subject.currency, invoice.amount_paid, JSON.stringify(snapshot),
      captureBalanceJson(charge), tax, invoice.amount_paid, intent.id, charge.id, charge.receipt_url, paidAt, now] }
  const inserted: BatchQuery = { query: 'SELECT 1 FROM payments WHERE id = ? AND updated_at = ? AND stripe_payment_intent_id = ?', params: [id, now, intent.id] }
  const [written] = await executeBatch(db, [insert, ...following(id, inserted)], { operation: `Record paid ${subject.subjectType} invoice` })
  const recorded = (written?.meta.changes ?? 0) === 1 ? id
    : (await queryFirst<{ id: string }>(db, 'SELECT id FROM payments WHERE stripe_account_id = ? AND livemode = ? AND stripe_payment_intent_id = ?', [stripeAccount, subject.livemode, intent.id]))?.id
  if (!recorded) throw new Error(`Payment for invoice ${invoice.id} was not recorded`)
  await publishEvent(env, {
    type: 'payment.captured', organization_id: organizationId, payment_id: recorded, intent_created: intent.created, saved_method_id: null, booking: null,
    notice: { kind: 'payment_captured', nativeId: intent.id, status: intent.status, amount: invoice.amount_paid, email: charge.billing_details.email ?? null },
  })
  return recorded
}

/** Refuses, before a receipt is saved, one for a month of a stay paid at checkout whose debit Stripe is still processing. */
export async function refuseProcessingInstallments(env: CloudflareEnv, payment: Payment, bookingId: string, months: string[]): Promise<void> {
  if (!checkoutPlan(payment)) return
  const stripe = paymentsStripe(env, Boolean(payment.livemode))
  const account = { stripeAccount: payment.stripe_account_id }
  for await (const { id, metadata } of stripe.invoices.list({ customer: await buyerCustomer(env.DB, payment), status: 'open', limit: 100 }, account)) {
    if (metadata?.[BOOKING_KEY] !== bookingId || !months.includes(metadata.blawby_period_start ?? '')) continue
    if (rentInvoiceProcessing(await stripe.invoices.retrieve(id, { expand: ['payments.data.payment.payment_intent'] }, account))) throw paymentProcessing()
  }
}

/**
 * A later month of a stay paid monthly, after money for it was recorded
 * outside Stripe or such a record was removed: Stripe is left to collect
 * exactly what the month still owes, on the card saved at checkout. A month
 * not yet due has its draft invoice set to that amount, deleted when nothing
 * is owed, or created when one is owed and none is scheduled. A month Stripe
 * already tried (open, its card failing) gets its replacement first, charged
 * now, and is then voided, so a retry finds the replacement by its key.
 */
export async function settleInstallmentOutside(env: CloudflareEnv, payment: Payment, bookingId: string, periodStart: string, remaining: number, change: string): Promise<void> {
  const plan = checkoutPlan(payment)
  if (!plan) return
  const standard = paymentFeeMode(JSON.parse(payment.price_snapshot_json)) === 'standard'
  const afterTax = standard && plan.automatic_tax
  const period = plan.installments.find(entry => entry.period_start === periodStart)
  if (!period || period === plan.installments[0]) return
  const stripe = paymentsStripe(env, Boolean(payment.livemode))
  const account = { stripeAccount: payment.stripe_account_id }
  const customer = await buyerCustomer(env.DB, payment)
  const currency = payment.currency.toLowerCase()
  const description = `${plan.title}, ${period.period_start} to ${period.period_end}`
  const metadata = { [BOOKING_KEY]: bookingId, blawby_payment_id: payment.id, blawby_period_start: period.period_start, blawby_period_end: period.period_end }
  const tax = { ...(plan.tax_behavior === 'unspecified' ? {} : { tax_behavior: plan.tax_behavior as 'inclusive' | 'exclusive' }), ...(plan.tax_code ? { tax_code: plan.tax_code } : {}) }
  const scheduled: Stripe.Invoice[] = []
  for (const status of ['draft', 'open'] as const) {
    for await (const invoice of stripe.invoices.list({ customer, status, limit: 100, expand: ['data.lines'] }, account)) {
      if (invoice.metadata?.[BOOKING_KEY] === bookingId && invoice.metadata?.blawby_period_start === periodStart) scheduled.push(invoice)
    }
  }
  const card = async () => {
    if (!payment.stripe_payment_intent_id) throw new Error(`Monthly stay payment ${payment.id} has no PaymentIntent`)
    const intent = await stripe.paymentIntents.retrieve(payment.stripe_payment_intent_id, {}, account)
    const method = typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id
    if (!method) throw new Error(`Monthly stay payment ${payment.id} saved no card`)
    return method
  }
  const createFor = async (amount: number, key: string, now: boolean) => {
    const dueAt = localDateTimeToInstant(period.period_start, '09:00', plan.timezone, 'compatible').getTime()
    const invoice = await stripe.invoices.create({
      customer, currency, collection_method: 'charge_automatically', auto_advance: !standard, default_payment_method: await card(),
      ...(now || standard ? {} : { automatically_finalizes_at: Math.floor(localDateTimeToInstant(period.period_start, '09:00', plan.timezone, 'compatible').getTime() / 1000) }),
      pending_invoice_items_behavior: 'exclude', automatic_tax: { enabled: plan.automatic_tax }, description,
      metadata: afterTax ? { ...metadata, [STAY_INVOICE_COLLECT_AT]: String(dueAt) } : metadata,
    }, { ...account, idempotencyKey: `stay-installment:${key}` })
    await stripe.invoiceItems.create({ customer, invoice: invoice.id, amount, currency, description, metadata, ...tax }, { ...account, idempotencyKey: `stay-installment-item:${key}` })
    if (afterTax) {
      const at = Number((await stripe.invoices.retrieve(invoice.id, {}, account)).metadata?.[STAY_INVOICE_COLLECT_AT])
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error('Stripe did not return the saved installment date')
      await publishEvent(env, { type: 'business.wake', organization_id: payment.organization_id, kind: 'checkout', due_at: at })
      return
    }
    const configured = standard ? await setInvoiceApplicationFee(stripe, invoice.id, payment.stripe_account_id,
      now ? undefined : Math.floor(localDateTimeToInstant(period.period_start, '09:00', plan.timezone, 'compatible').getTime() / 1000)) : invoice
    if (now && configured.status === 'draft') await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: true }, account)
  }
  if (!scheduled.length) {
    if (remaining > 0) await createFor(remaining, `${bookingId}:${periodStart}:${change}`, periodStart <= localDateAt(new Date(), plan.timezone))
    return
  }
  // A month is collected through exactly one invoice: a draft not yet due if there is one, otherwise the newest
  // open one (a replacement made on an earlier attempt). Every other one is removed before the keeper is set.
  const drafts = scheduled.filter(invoice => invoice.status === 'draft').sort((left, right) => right.created - left.created)
  const opens = scheduled.filter(invoice => invoice.status === 'open').sort((left, right) => right.created - left.created)
  const keeper = drafts.find(invoice => !revisionSource(invoice)) ?? opens[0] ?? drafts[0]!
  const sameAmount = remaining > 0 && keeper.lines.data.length === 1 && keeper.lines.data[0]!.amount === remaining
  for (const invoice of scheduled) {
    if (invoice.id === keeper.id || (sameAmount && revisionSource(invoice) === keeper.id)) continue
    if (invoice.status === 'draft') await stripe.invoices.del(invoice.id!, {}, account)
    else await stripe.invoices.voidInvoice(invoice.id!, {}, account)
  }
  if (keeper.status === 'draft') {
    if (remaining <= 0) { await stripe.invoices.del(keeper.id!, {}, account); return }
    const line = keeper.lines.data[0]
    const item = typeof line?.parent?.invoice_item_details?.invoice_item === 'string' ? line.parent.invoice_item_details.invoice_item : null
    if (!item || keeper.lines.data.length !== 1) throw new Error(`Monthly stay invoice ${keeper.id} has no single month to change`)
    const changed = line!.amount !== remaining
    if (changed) {
      if (standard && keeper.auto_advance) await stripe.invoices.update(keeper.id, { auto_advance: false }, account)
      await stripe.invoiceItems.update(item, { amount: remaining }, account)
    }
    if (afterTax) {
      const dueAt = Number(keeper.metadata?.[STAY_INVOICE_COLLECT_AT])
      if (!Number.isSafeInteger(dueAt) || dueAt <= 0) throw new Error('Stripe did not return the saved installment date')
      await publishEvent(env, { type: 'business.wake', organization_id: payment.organization_id, kind: 'checkout', due_at: dueAt })
    } else if (standard && (changed || !keeper.auto_advance)) {
      const at = Math.floor(localDateTimeToInstant(period.period_start, '09:00', plan.timezone, 'compatible').getTime() / 1000)
      const due = at <= Date.now() / 1000
      const configured = await setInvoiceApplicationFee(stripe, keeper.id, payment.stripe_account_id, due ? undefined : at)
      if (due && configured.status === 'draft') await stripe.invoices.finalizeInvoice(keeper.id, { auto_advance: true }, account)
    }
    return
  }
  if (sameAmount) return
  // Void a taxable original or revision before arming collection for its replacement.
  if (afterTax) {
    await stripe.invoices.voidInvoice(keeper.id, {}, account)
    if (remaining > 0) await createFor(remaining, `${bookingId}:${periodStart}:${change}`, true)
    return
  }
  if (remaining > 0) await createFor(remaining, `${keeper.id}:${change}`, true)
  await stripe.invoices.voidInvoice(keeper.id, {}, account)
}

/** A cancelled stay's months Stripe has not collected: drafts are deleted, finalized ones voided. */
export async function cancelStayInstallments(env: CloudflareEnv, payment: Payment, bookingId: string): Promise<void> {
  if (!checkoutPlan(payment)) return
  const stripe = paymentsStripe(env, Boolean(payment.livemode))
  const account = { stripeAccount: payment.stripe_account_id }
  const customer = await buyerCustomer(env.DB, payment)
  for (const status of ['draft', 'open'] as const) {
    for await (const invoice of stripe.invoices.list({ customer, status, limit: 100 }, account)) {
      if (invoice.metadata?.[BOOKING_KEY] !== bookingId) continue
      if (status === 'draft') await stripe.invoices.del(invoice.id, {}, account)
      else await stripe.invoices.voidInvoice(invoice.id, {}, account)
    }
  }
}

/** The tenant's page for authorizing payments, while the business waits for it. One they just completed is about to take effect, so nothing may replace it. */
async function pendingEnrollment(env: Parameters<typeof paymentsStripe>[0], autopay: RentSettings['autopay']): Promise<Stripe.Checkout.Session | null> {
  if (autopay?.stopping_at) throw new HTTPError({ statusCode: 409, message: 'Finish stopping the previous autopay enrollment before inviting the tenant.' })
  if (!autopay || autopay.activated_at) return null
  const session = await paymentsStripe(env, autopay.livemode).checkout.sessions.retrieve(autopay.session_id, {}, { stripeAccount: autopay.stripe_account_id })
  if (session.status === 'complete') throw new HTTPError({ statusCode: 409, message: 'The tenant has just authorized payments. Reload the reservation in a moment.' })
  return session
}

/** Messages the guest a page to pay on; `queries` are saved with the message or not at all. */
async function sendPaymentPage(db: DbClient, env: CloudflareEnv, input: { organizationId: string; booking: RentBooking; idempotencyKey: string; actorUserId?: string; body: string; facts?: MessageFacts; queries?: BatchQuery[]; failure: string }) {
  const { organizationId, booking, idempotencyKey, actorUserId, body, facts, queries = [] } = input
  const threadId = booking.conversation_id
  const { outcome } = await sendScheduledGuestReply(db, { env, organizationId, threadId, actorUserId, idempotencyKey, body, facts,
    extra: queries.length ? [mustExist('SELECT 1 FROM messages WHERE dedupe_key=? AND body=?', [operationDedupeKey({ threadId, idempotencyKey }), body.trim()]), ...queries] : undefined })
  if (!outcome.ok && outcome.reason === 'invalid_transition') {
    throw new HTTPError({ statusCode: 409, message: outcome.message, data: { code: 'IDEMPOTENCY_CONFLICT', field: 'idempotency_key' } })
  }
  if (!outcome.ok) throw new HTTPError({ statusCode: 502, message: input.failure, data: outcome })
}

export async function inviteRentAutopay(db: DbClient, env: CloudflareEnv, input: {
  organizationId: string; bookingId: string; periodStart: string; idempotencyKey: string; reviewKey: string
  /** Money asked for with the invitation: Stripe charges it once the tenant saves a payment method. */
  request?: { amountMinor: number; covers: Covered; owedMinor: number; message: string; note?: string; actorUserId?: string }
}) {
  const { organizationId, bookingId, periodStart, idempotencyKey } = input
  const [state, setup] = await Promise.all([
    rentState(db, organizationId, bookingId), readStripeCheckoutSetup(db, organizationId, env),
  ])
  if (!state) throw new HTTPError({ statusCode: 404, message: 'This reservation has no existing lease to enroll.' })
  const { booking, stay, periods, settings } = state
  if (!stay.monthly_rate_minor) throw new HTTPError({ statusCode: 422, message: 'Confirm the monthly rent from the signed lease first.' })
  if (input.reviewKey !== await rentReviewKey(booking.version, periods)) {
    throw new HTTPError({ statusCode: 409, message: 'The rent ledger changed. Review the latest balances before inviting the tenant.' })
  }
  const email = booking.guest_email
  if (!email || guestEmailRefusal(env, email)) throw new HTTPError({ statusCode: 422, message: 'Add the tenant’s email address first.' })
  if (setup.missing.length || !setup.connected?.stripe_account_id || setup.livemode === null) {
    throw new HTTPError({ statusCode: 409, message: 'Set up payments before inviting the tenant.' })
  }
  const today = localDateAt(new Date(), stay.timezone)
  if (settings.rent_schedule?.stopped_on) throw new HTTPError({ statusCode: 409, message: 'Rent collection has ended for this lease.' })
  const ongoing = settings.rent_schedule?.last_due_on === null
  const owed = periods.filter(period => period.period_start >= periodStart && period.amount_minor > period.paid_minor)
  const first = owed.find(period => period.period_start === periodStart && (input.request || period.due_on > today))
  if (!first || !isCurrencyCode(stay.currency)) {
    throw new HTTPError({ statusCode: 422, message: 'Choose an unpaid future rent period.' })
  }
  const requestMinor = input.request?.amountMinor ?? 0
  const livemode = setup.livemode
  const stripe = paymentsStripe(env, livemode)
  const stripeAccount = setup.connected.stripe_account_id
  const account = { stripeAccount }
  const maximum = Math.max(...owed.map(period => period.amount_minor))
  const total = owed.reduce((sum, period) => sum + period.amount_minor, 0)
  const authorizedTotal = ongoing ? 'ongoing' : String(total)
  const { autopay } = settings
  if (autopay && !autopay.activated_at && (autopay.stripe_account_id !== stripeAccount || autopay.livemode !== livemode)) throw new HTTPError({ statusCode: 409, message: 'Stop the previous invitation before changing payment accounts.' })
  const old = await pendingEnrollment(env, autopay)
  if (autopay?.activated_at) throw new HTTPError({ statusCode: 409, message: 'Automatic rent payments are already on.' })
  if (!input.request && (autopay?.requested_minor && old?.status === 'open' || await queryFirst(db, `SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink}
    AND json_extract(price_snapshot_json,'$.installment.period_start') IS NULL`, [organizationId, bookingId]))) {
    throw new HTTPError({ statusCode: 409, message: 'The guest has not paid the money you requested yet. Invite them to set up autopay once they have.' })
  }
  const months = input.request ? coveredMonths(input.request.covers) : '[]'
  const replaced = input.request ? await replaceableRent(db, env, organizationId, bookingId, months) : []
  // The same invitation is sent again while its page is open; each request for money has a page of its own.
  let session = old?.status === 'open' && !input.request && !autopay?.requested_minor && autopay?.period_start === periodStart
    && old.metadata?.blawby_maximum_minor === String(maximum) && old.metadata.blawby_total_minor === authorizedTotal ? old : null
  // The same invitation is the same page at Stripe; once what it authorizes has changed it is another.
  const scope = `rent-autopay:${await creationRequestHash([organizationId, bookingId, idempotencyKey, requestMinor, maximum, authorizedTotal, email, booking.guest_name, booking.version, booking.rent_settings_json])}`
  const second = settings.rent_schedule?.second_amount_minor
  const scheduleText = second && stay.monthly_rate_minor && settings.rent_schedule?.second_due_day
    ? `Monthly rent is split into ${formatMinorAmount(stay.monthly_rate_minor - second, stay.currency, 'en')} due on day ${settings.rent_due_day} and ${formatMinorAmount(second, stay.currency, 'en')} due on day ${settings.rent_schedule.second_due_day}.`
    : `Up to ${formatMinorAmount(maximum, stay.currency, 'en')} per rent period.`
  const dueText = requestMinor ? `${formatMinorAmount(requestMinor, stay.currency, 'en')} is charged today.` : 'Nothing is charged today.'
  const pay = input.request ? `Pay ${formatMinorAmount(requestMinor, stay.currency, 'en')}` : 'Save your payment method'
  const invite = (url: string, queries?: BatchQuery[]) => sendPaymentPage(db, env, { organizationId, booking, queries, failure: 'The automatic payment invitation could not be emailed.',
    facts: { links: [{ label: pay, url }], request_note: input.request?.note },
    ...(input.request ? { actorUserId: input.request.actorUserId, idempotencyKey: MONEY_REQUEST_MESSAGE + idempotencyKey } : { idempotencyKey: `rent-autopay:${bookingId}:${idempotencyKey}:email` }),
    body: input.request
      ? `${input.request.message}\n\n${pay}:\n${url}\n\nStripe charges this when you save your payment method, then charges later rent on the date it is due. This link works for 24 hours.`
      : `Set up automatic rent payments for ${booking.home_name} starting ${longDate(first.due_on)}. Stripe will ask you to authorize future payments. Nothing is charged when you save your payment method.\n\n${pay}:\n${url}` })
  if (session?.url) await invite(session.url)
  else {
    const customer = await stripe.customers.create({ email, ...(booking.guest_name ? { name: booking.guest_name } : {}), metadata: { [BOOKING_KEY]: bookingId } },
      { ...account, idempotencyKey: `${scope}:customer` })
    session = await stripe.checkout.sessions.create({
      mode: 'setup', currency: stay.currency.toLowerCase(), customer: customer.id, integration_identifier: 'blawby-rent-autopay-rxkfrqpa',
      metadata: { [BOOKING_KEY]: bookingId, blawby_rent_autopay: '1', blawby_period_start: periodStart,
        blawby_maximum_minor: String(maximum), blawby_total_minor: authorizedTotal,
        blawby_rent_end: ongoing ? 'ongoing' : settings.rent_schedule?.last_due_on ?? stay.check_out_date,
        blawby_due_day: String(settings.rent_due_day ?? ''), blawby_first_due: first.due_on,
        blawby_rent_schedule: JSON.stringify(settings.rent_schedule ?? null) },
      success_url: `${platformOrigin(env)}/rent-autopay?status=submitted`,
      cancel_url: `${platformOrigin(env)}/rent-autopay?status=cancelled`,
      custom_text: { submit: { message: `Save your payment method to authorize monthly rent for ${booking.home_name} starting ${longDate(first.due_on)}. ${scheduleText} ${ongoing ? 'The schedule continues until automatic payments are stopped.' : `The authorization ends ${longDate(settings.rent_schedule?.last_due_on ?? stay.check_out_date)}.`} Payments already recorded reduce what is charged. ${dueText} Contact ${booking.organization_name} to stop automatic payments.` } },
    }, { ...account, idempotencyKey: `${scope}:checkout` })
    const { id, url } = session
    if (!url) throw new Error('Stripe did not provide the rent enrollment URL')
    const enrolled: BatchQuery = { query: "SELECT 1 FROM bookings WHERE organization_id=? AND id=? AND json_extract(rent_settings_json,'$.autopay.session_id')=?", params: [organizationId, bookingId, id] }
    const superseded = autopay && autopay.session_id !== id ? autopay : null
    await replacePayPage({ db, committed: enrolled,
      commit: () => invite(url, [
        receiptsAre(organizationId, bookingId, state.money.payments),
        mustExist(`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentForMonths})`, [organizationId, bookingId, months]),
        rentSettingQuery({ organizationId, bookingId, version: booking.version, key: 'autopay', expectedSession: superseded ? null : autopay?.session_id ?? null,
          value: { session_id: id, stripe_account_id: stripeAccount, livemode, period_start: periodStart,
            ...(input.request ? { requested_minor: requestMinor, requested_owed_minor: input.request.owedMinor, requested_key: idempotencyKey, requested_covers: input.request.covers } : {}) } }),
        mustExist(enrolled.query, enrolled.params ?? []),
      ]),
      retire: async () => {
        for (const open of replaced) await closeReplacedRent(db, env, organizationId, open)
        // An open page still asks for what the lease owed when it was sent.
        if (superseded) await closeEnrollment(db, env, organizationId, bookingId, superseded, old)
      } })
  }
  return { invitation_sent: true }
}

/**
 * Request money from the guest of a stay the business entered, in one message
 * in their conversation. `amountMinor` is everything due to date, or before
 * anything is due the next to fall due, unless the
 * host names another amount, up to all the stay still owes. A lease with later
 * months at a monthly rate also asks for the authorization to collect them,
 * when the amount covers everything due.
 */
export async function sendMoneyRequest(db: DbClient, env: CloudflareEnv, input: {
  organizationId: string; bookingId: string; idempotencyKey: string; amountMinor?: number; note?: string; actorUserId?: string; oneTimeCategory?: OneTimeRentCategory
}) {
  const { organizationId, bookingId, idempotencyKey, actorUserId, oneTimeCategory } = input
  const now = new Date()
  // The reservation's version is read before its money, so a change to either since then stops the write.
  const booking = await rentBooking(db, organizationId, bookingId)
  const [row, setup] = await Promise.all([readUnpaidRow(db, organizationId, bookingId), readStripeCheckoutSetup(db, organizationId, env)])
  const refused = (refusal: MoneyRequestRefusal) => new HTTPError({ statusCode: 409, message: moneyRequestRefusalText(refusal, 'en'), data: refusal === 'guest_email' ? { code: 'GUEST_UNREACHABLE', field: 'guest_email' } : { code: 'MONEY_NOT_REQUESTABLE', field: 'booking_id' } })
  if (!row || !booking || !isCurrencyCode(row.currency)) throw refused('stay')
  const { currency } = row
  const { autopay } = rentSettings(booking.rent_settings_json)
  const result = (amountMinor: number, covers: Covered, authorizes: boolean, paymentId?: string) => ({ booking_id: bookingId, money_requested: true, amount_minor: amountMinor, currency, covers: covers.map(due => due.label), autopay_requested: authorizes, ...(paymentId ? { payment_id: paymentId } : {}) })
  const page = { organizationId, booking, idempotencyKey: MONEY_REQUEST_MESSAGE + idempotencyKey, failure: 'The request could not be sent to the guest.' }

  // The key already made a request: the same one is returned, its message sent if it was not, and nothing is created.
  const message = await findMessageByDedupeKey(db, operationDedupeKey({ threadId: booking.conversation_id, idempotencyKey: page.idempotencyKey }))
  if (message) {
    const payment = await queryFirst<Payment>(db, `SELECT * FROM payments WHERE organization_id=? AND subject_type='booking' AND subject_id=?
      AND json_extract(price_snapshot_json,'$.request.key')=?`, [organizationId, bookingId, idempotencyKey])
    const saved = payment ? (JSON.parse(payment.price_snapshot_json) as RentSnapshot).request : undefined
    const covers = saved?.covers ?? (autopay?.requested_key === idempotencyKey ? autopay.requested_covers : undefined)
    const amountMinor = payment?.amount ?? autopay?.requested_minor
    if (!covers || !amountMinor || !message.body) throw new HTTPError({ statusCode: 409, message: 'This request was closed. Reload the reservation to request money again.' })
    if (input.amountMinor !== undefined && input.amountMinor !== amountMinor) throw new HTTPError({ statusCode: 409, message: 'This request was already sent for another amount.', data: { code: 'IDEMPOTENCY_CONFLICT', field: 'idempotency_key' } })
    if (oneTimeCategory !== saved?.one_time_category || (oneTimeCategory && input.note !== saved?.note)) throw new HTTPError({ statusCode: 409, message: 'This key already sent a different payment request.', data: { code: 'IDEMPOTENCY_CONFLICT', field: 'idempotency_key' } })
    await sendPaymentPage(db, env, { ...page, actorUserId: message.author_user_id ?? undefined, body: message.body })
    return result(amountMinor, covers, !payment, oneTimeCategory && payment?.id)
  }

  const stay: StayMoneyFacts = { ...row, ...ledgerStay(row), currency }
  if (oneTimeCategory) {
    const amount = input.amountMinor
    if (!stay.monthly_rate_minor || !stayMoney(stay, stay, now).installments || row.installments_json) throw refused('stay')
    if (setup.missing.length) throw refused('payments')
    if (row.guest_email ? guestEmailRefusal(env, row.guest_email) : !row.guest_account_readable) throw refused('guest_email')
    if (!amount || chargeableMinor(amount, currency) !== amount) {
      throw new HTTPError({ statusCode: 422, message: 'Enter an amount that can be charged in this currency.', data: { code: 'INVALID_STAY_FIELD', field: 'amount_minor' } })
    }
    const label = platformText('en', `cms.lease_charge_${oneTimeCategory}`)
    const covers = [{ period_start: null, label }]
    const pay = `Pay ${formatMinorAmount(amount, currency, 'en')}`
    const text = [`${booking.organization_name} requested a one-time payment for ${booking.home_name}.`, label, input.note].filter(Boolean).join('\n')
    const invoice = await rentInvoice(db, env, { organizationId, bookingId, periodStart: null, request: {
      key: idempotencyKey, amountMinor: amount, covers, read: { booking, stay }, oneTime: { category: oneTimeCategory, note: input.note },
      commit: (url, queries) => sendPaymentPage(db, env, { ...page, queries, actorUserId, body: `${text}\n\n${pay}:\n${url}`, facts: { links: [{ label: pay, url }], request_note: input.note } }),
    } })
    return result(amount, covers, false, invoice.metadata?.blawby_payment_id)
  }

  // Everything that can refuse the request is asked before anything is closed or created.
  const { ask, refusal } = moneyRequest(row, setup.missing.length === 0, env, now)
  if (refusal) throw refused(refusal)
  const amountMinor = input.amountMinor ?? ask.due_minor
  const money = (minor: number) => formatMinorAmount(minor, currency, 'en')
  const refuse = (text: string): never => { throw new HTTPError({ statusCode: 422, message: text, data: { code: 'INVALID_STAY_FIELD', field: 'amount_minor' } }) }
  if (amountMinor < ask.minimum_minor) refuse(`Stripe’s minimum charge amount is ${money(ask.minimum_minor)}.`)
  if (amountMinor > ask.owed_minor) refuse(`Request at most ${money(ask.owed_minor)}.`)
  if (amountMinor % ask.step_minor) refuse(`Request a multiple of ${money(ask.step_minor)}.`)
  const gap = ask.gaps.find(entry => amountMinor >= entry.from && amountMinor <= entry.to)
  if (gap) refuse(`Request ${gap.below ? `up to ${money(gap.below)}, or ` : ''}at least ${money(gap.above)}. We can’t charge what is left otherwise.`)
  const ledger = stayMoney(stay, stay, now)
  const lease = ask.autopay && amountMinor >= ask.due_minor ? ledger.installments : null
  // What the amount pays, by the ledger's own order: the oldest unpaid month first.
  const after = new Map(stayDues(stay, moneyWithRequest(stay, stay, amountMinor, now), now).map(due => [due.key, due.owed_minor]))
  const covered = stayDues(stay, ledger, now).filter(due => (after.get(due.key) ?? 0) < due.owed_minor)
  const covers = covered.map(due => ({ period_start: due.period_start, label: due.label }))
  const text = [input.note, `${booking.organization_name} requested ${money(amountMinor)} for ${booking.home_name}.\n${covers.map(due => due.label).join('\n')}`].filter(Boolean).join('\n\n')
  const pay = `Pay ${money(amountMinor)}`
  if (lease) {
    await inviteRentAutopay(db, env, { organizationId, bookingId, periodStart: ask.due[0]!.period_start!, idempotencyKey, reviewKey: await rentReviewKey(booking.version, lease),
      request: { amountMinor, covers, owedMinor: covered.reduce((sum, due) => sum + due.owed_minor, 0), message: text, note: input.note, actorUserId } })
  } else {
    // An invitation that asked for money too is replaced by this request; one for later rent alone stands.
    const pending = await pendingEnrollment(env, autopay?.activated_at ? undefined : autopay)
    const replaced = autopay?.requested_minor && !autopay.activated_at ? autopay : null
    await rentInvoice(db, env, { organizationId, bookingId, periodStart: null, request: { key: idempotencyKey, amountMinor, covers, read: { booking, stay },
      withdraw: replaced ? () => closeEnrollment(db, env, organizationId, bookingId, replaced, pending) : undefined, commit: async (url, queries) => {
      await sendPaymentPage(db, env, { ...page, actorUserId, body: `${text}\n\n${pay}:\n${url}`, facts: { links: [{ label: pay, url }], request_note: input.note }, queries })
    } } })
  }
  return result(amountMinor, covers, Boolean(lease))
}

/** Only Stripe's signed completion can authorize future charges. The hosted return page is informational. */
export async function activateRentAutopay(db: DbClient, stripe: Stripe, env: CloudflareEnv, organizationId: string, stripeAccount: string, session: Stripe.Checkout.Session, changedPeriod?: string | null) {
  const bookingId = session.metadata?.[BOOKING_KEY]
  if (!bookingId || session.mode !== 'setup' || session.status !== 'complete') throw new Error('Stripe returned an incomplete rent enrollment')
  const state = await rentState(db, organizationId, bookingId)
  const enrollment = state?.settings.autopay
  if (!state || enrollment?.session_id !== session.id || enrollment.stopping_at) return
  if (enrollment.stripe_account_id !== stripeAccount || enrollment.livemode !== session.livemode
    || enrollment.period_start !== session.metadata?.blawby_period_start) {
    throw new Error('The authorized rent enrollment no longer matches the reservation')
  }
  const intentId = typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id
  if (!intentId) throw new Error('The rent enrollment has no SetupIntent')
  const intent = await stripe.setupIntents.retrieve(intentId, {}, { stripeAccount })
  const customer = typeof intent.customer === 'string' ? intent.customer : intent.customer?.id
  const paymentMethod = typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id
  const sessionCustomer = typeof session.customer === 'string' ? session.customer : session.customer?.id
  if (intent.status !== 'succeeded' || !customer || customer !== sessionCustomer || !paymentMethod) throw new Error('Stripe has not authorized this tenant payment method')
  // The first activation also collects the money requested with it, less what was received toward the same months since; later months it pays toward are scheduled once it is paid.
  const covered = new Set(enrollment.requested_covers?.map(entry => entry.period_start))
  const stillOwed = stayDues(state.stay, state.money).reduce((sum, entry) => sum + (covered.has(entry.period_start) ? entry.owed_minor : 0), 0)
  // A rest too small for Stripe to charge stays owed.
  const requestMinor = enrollment.activated_at ? 0 : chargeableMinor((enrollment.requested_minor ?? 0) - Math.max(0, (enrollment.requested_owed_minor ?? 0) - stillOwed), state.stay.currency)
  const requested = new Map(moneyWithRequest(state.stay, state.stay, requestMinor).installments?.map(period => [period.period_start, period.paid_minor]))
  const due = state.periods.filter(period => period.period_start >= enrollment.period_start && rentChargedAt(period.due_on, state.stay.timezone) > Date.now()
    && period.amount_minor > period.paid_minor && chargeableMinor(period.amount_minor - period.paid_minor, state.stay.currency) === period.amount_minor - period.paid_minor && requested.get(period.period_start) === period.paid_minor)
  const max = Number(session.metadata?.blawby_maximum_minor)
  const ongoing = state.settings.rent_schedule?.last_due_on === null
  const total = Number(session.metadata?.blawby_total_minor)
  if (!Number.isSafeInteger(max) || (ongoing ? session.metadata?.blawby_total_minor !== 'ongoing' : !Number.isSafeInteger(total))
    || session.metadata?.blawby_rent_end !== (ongoing ? 'ongoing' : state.settings.rent_schedule?.last_due_on ?? state.stay.check_out_date)
    || session.metadata?.blawby_due_day !== String(state.settings.rent_due_day ?? '')
    || (session.metadata?.blawby_rent_schedule ?? 'null') !== JSON.stringify(state.settings.rent_schedule ?? null)
    || session.metadata?.blawby_first_due !== state.periods.find(period => period.period_start === enrollment.period_start)?.due_on
    || due.some(period => period.amount_minor > max) || (!ongoing && due.reduce((sum, period) => sum + period.amount_minor, 0) > total)) {
    throw new Error('The future rent differs from the amount or schedule the tenant authorized')
  }
  const authorization = { sessionId: session.id, customer, paymentMethod, stripeAccount }
  if (requestMinor) await rentInvoice(db, env, { organizationId, bookingId, periodStart: null, request: { amountMinor: requestMinor, covers: enrollment.requested_covers ?? [] } },
    { ...authorization, maxMinor: requestMinor, expectedMinor: requestMinor, expectedDate: '' })
  // The months being paid already wait for it: those the money requested with the authorization covers, and any the guest is paying through a link they had.
  const collecting = new Set<string | null>()
  for (const row of await queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink} ORDER BY created_at, id`, [organizationId, bookingId])) {
    const { autopay_session_id: authorized, request, installment } = JSON.parse(row.price_snapshot_json) as RentSnapshot
    if (authorized === session.id ? request : (await rentAtStripe(env, row)).settling) for (const month of request?.covers ?? [installment]) collecting.add(month.period_start)
  }
  for (const period of due.filter(period => !collecting.has(period.period_start) && (!changedPeriod || period.period_start === changedPeriod))) {
    await rentInvoice(db, env, { organizationId, bookingId, periodStart: period.period_start },
      { ...authorization, maxMinor: max, expectedMinor: period.amount_minor - period.paid_minor, expectedDate: period.due_on })
  }
  if (!enrollment.activated_at) {
    await writeRentSetting(db, { organizationId, bookingId, version: state.booking.version, key: 'autopay', expectedSession: session.id,
      value: { ...enrollment, activated_at: new Date().toISOString() } })
    // Stripe may have collected the request already: what it left of a later month is scheduled now that authorization stands.
    if (requestMinor) await refreshRentAutopay(db, env, organizationId, bookingId, null)
  }
}

export async function stopRentAutopay(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, bookingId: string) {
  const booking = await rentBooking(db, organizationId, bookingId)
  const enrollment = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (!booking || !enrollment) return { autopay_enabled: false }
  await execute(db, "UPDATE bookings SET rent_settings_json=json_set(rent_settings_json,'$.autopay.stopping_at',?) WHERE organization_id=? AND id=? AND json_extract(rent_settings_json,'$.autopay.session_id')=?",
    [enrollment.stopping_at ?? new Date().toISOString(), organizationId, bookingId, enrollment.session_id])
  const stripe = paymentsStripe(env, enrollment.livemode)
  const account = { stripeAccount: enrollment.stripe_account_id }
  const session = await stripe.checkout.sessions.retrieve(enrollment.session_id, {}, account)
  if (session.status === 'open') await stripe.checkout.sessions.expire(session.id, {}, account)
  await voidStayRentInvoices(db, env, organizationId, bookingId, null, session.id)
  await forgetEnrollment(db, organizationId, bookingId, session.id)
  return { autopay_enabled: false }
}

/** An invitation the tenant has not answered, refused once they have. Returns what closes its page, for when the change that withdraws it is saved. */
export async function unansweredInvitation(env: Parameters<typeof paymentsStripe>[0], autopay: NonNullable<RentSettings['autopay']>) {
  const session = await pendingEnrollment(env, autopay)
  return async () => {
    if (session?.status === 'open') await paymentsStripe(env, autopay.livemode).checkout.sessions.expire(session.id, {}, { stripeAccount: autopay.stripe_account_id })
  }
}

export async function refreshRentAutopay(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, period: string | null) {
  const booking = await rentBooking(db, organizationId, bookingId)
  const enrollment = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (!enrollment?.activated_at || enrollment.stopping_at || (period && period < enrollment.period_start)) return
  const stripe = paymentsStripe(env, enrollment.livemode)
  const session = await stripe.checkout.sessions.retrieve(enrollment.session_id, {}, { stripeAccount: enrollment.stripe_account_id })
  await activateRentAutopay(db, stripe, env, organizationId, enrollment.stripe_account_id, session, period)
}
