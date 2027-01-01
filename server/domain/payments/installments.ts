import type Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { execute, executeBatch, queryAll, queryAllPages, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publishEvent } from '~/server/events'
import { BusinessWakeFailure } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import { paymentsStripe, readStripeCheckoutSetup, servicedStripeAccount } from '~/server/utils/stripe-connect'
import { isStayInstallments, type StayInstallment } from '~/shared/stay-installments'
import { formatCalendarDate, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { isChannelManagedStay } from '~/shared/bookings'
import { captureBalanceJson, depositPart, paymentApplicationFee, paymentFeeMode } from './fee-treatment'
import { quotePaymentsBillingFx } from './fx'
import type { Payment } from './index'
import { depositTaskQuery, MONEY_REQUEST_MESSAGE, moneyWithRequest, moveInDueOn, readStayMoney, readUnpaidRow, receiptsAre, receiptsChanged, rentChargedAt, rentLabel, moneyRequest, moneyRequestRefusalText, type MoneyRequestRefusal, stayDues, stayMoney, stayMoneyQuery, stayMoneyTaskQueries, ledgerStay, depositDue, type StayMoneyFacts } from '~/server/domain/unpaid'
import { rentState, rentStateFrom, rentBooking, rentBookingQuery, rentSettings, rentSettingQuery, rentReviewKey, writeRentSetting, type RentBooking, type RentSettings, type RequestedCover } from '~/server/domain/rent-settings'
import { depositPaidQueries, depositReceivedSql } from '~/server/domain/deposits'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { operationDedupeKey, sendScheduledGuestReply, type MessageFacts } from '~/server/domain/guest-threads/operations'
import { findMessageByDedupeKey } from '~/server/domain/conversations'
import { creationRequestHash } from '~/server/utils/organization-events'
import { chargeableMinor, isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { depositLabel } from '~/shared/deposits'
import { guestEmailRefusal } from '~/server/utils/email-delivery'

/**
 * A long stay's later months (#1907). Stripe collects them: each is a draft
 * invoice on the business's connected account. Stripe charges the card
 * saved at checkout, and Blawby records paid invoices and cancels unpaid
 * ones when the stay is cancelled.
 */

const BOOKING_KEY = 'blawby_booking_id'

const openRentLink = `subject_type='booking' AND captured_amount=0
  AND json_extract(price_snapshot_json, '$.rent_link') = 1`

/** The open invoices that pay toward any of a JSON list of months: the month's own, and a request covering it. '' is a stay's balance, 'deposit' its deposit. */
const openRentForMonths = `${openRentLink} AND EXISTS (SELECT 1 FROM json_each(?) AS month
  WHERE month.value = json_extract(price_snapshot_json,'$.installment.period_start')
     OR month.value IN (SELECT CASE coalesce(json_extract(covered.value,'$.kind'),'rent') WHEN 'rent' THEN coalesce(json_extract(covered.value,'$.period_start'),'') ELSE json_extract(covered.value,'$.kind') END
       FROM json_each(price_snapshot_json,'$.request.covers') AS covered))`
const requestsDeposit = `EXISTS (SELECT 1 FROM json_each(price_snapshot_json,'$.request.covers') line WHERE json_extract(line.value,'$.kind')='deposit')`
const hostedDepositRequest = `${openRentLink} AND json_extract(price_snapshot_json,'$.autopay_session_id') IS NULL
  AND (${requestsDeposit} OR json_extract(price_snapshot_json,'$.request.key') LIKE 'deposit-receipt:%' OR json_extract(price_snapshot_json,'$.request.key') LIKE 'deposit-terms:%')`

export const openStayRentInvoiceSql = (booking: string) => `EXISTS (SELECT 1 FROM payments WHERE
  organization_id=${booking}.organization_id AND subject_id=${booking}.id AND ${openRentLink})`

type AuthorizedRent = { sessionId: string; customer: string; paymentMethod: string; stripeAccount: string; maxMinor: number; expectedMinor: number; expectedDate: string }
type Covered = RequestedCover[]
type RentSnapshot = { invoice_id: string; installment: { period_start: string | null; period_end: string | null }; autopay_session_id?: string; request?: { key?: string; covers: Covered } }
type RentInvoiceInput = { organizationId: string; bookingId: string; allowFuture?: boolean }
  & ({ periodStart: string } | { periodStart: null; request: {
    amountMinor: number; covers: Covered; key?: string
    /** What is left of move-in costs once their deposit was received another way: due the day the stay starts all the same. */
    movesIn?: boolean
    /** The stay as the amount was checked against it: any change to it since stops the write. */
    read?: { booking: RentBooking; stay: StayMoneyFacts }
    /** Writes the request with the message that carries its page. */
    commit?: (payUrl: string, queries: BatchQuery[]) => Promise<void>
    /** Withdraws the unanswered autopay invitation the request takes the place of. */
    withdraw?: () => Promise<void>
    /** The hosted requests this one takes the place of. They stay payable until it is saved. */
    replacing?: OpenRentRow[]
    /** The change to the deposit, saved with the request that follows from it. */
    receipt?: BatchQuery[]
  } })

const longDate = (day: string) => formatCalendarDate(day, 'en', { month: 'long', day: 'numeric', year: 'numeric' })
/** What a request collects that another could collect too; a one-time charge belongs to its own request alone. */
const coveredMonths = (covers: Covered) => JSON.stringify(covers.flatMap(due => due.kind === 'fee' ? [] : [due.kind === 'deposit' ? 'deposit' : due.period_start ?? MONEY_REQUEST]))
/** What the business keeps of a deposit from the day it is paid, which the tenant reads before paying. */
const nonrefundableNote = (terms: number | null, received: number, currency: CurrencyCode) => (terms ?? 0) > received ? `${formatMinorAmount(terms! - received, currency, 'en')} is nonrefundable` : null
type DepositNow = { organization_id: string; deposit_minor: number | null; owed: number; terms: number | null; received: number }
/** What is still owed of a booking's deposit, and its present terms. */
const depositNowQuery = (bookingId: string): BatchQuery => ({ query: `SELECT b.organization_id, b.deposit_minor, MAX(0, coalesce(b.deposit_minor,0) - ${depositReceivedSql('b.organization_id', 'b.id')}) AS owed, b.deposit_nonrefundable_minor AS terms,
  ${depositReceivedSql('b.organization_id', 'b.id')} AS received FROM bookings b WHERE b.id=?`, params: [bookingId] })
/** A request's lines with its deposit as it stands now. */
function withDepositNow(covers: Covered, now: DepositNow, currency: CurrencyCode): Covered {
  return covers.flatMap(line => line.kind !== 'deposit' ? [line] : now.owed ? [{ ...line, amount_minor: Math.min(line.amount_minor!, now.owed), note: nonrefundableNote(now.terms, now.received, currency) }] : [])
}
const coversDeposit = (covers: Covered) => covers.some(due => due.kind === 'deposit')
const sameLines = (left: Covered, right: Covered) => JSON.stringify(left.map(line => [line.kind, line.period_start, line.amount_minor, line.note])) === JSON.stringify(right.map(line => [line.kind, line.period_start, line.amount_minor, line.note]))
const authorizedRequestPaid = `SELECT 1 FROM payments WHERE organization_id=? AND subject_type='booking' AND subject_id=? AND captured_amount>0
  AND json_extract(price_snapshot_json,'$.autopay_session_id')=? AND json_type(price_snapshot_json,'$.request') IS NOT NULL`
/** When the money requested with an authorization was asked for. */
const requestSentQuery = (bookingId: string, sessionId: string): BatchQuery => ({ query: `SELECT m.created_at FROM bookings b JOIN conversations c ON c.organization_id=b.organization_id AND c.booking_id=b.id AND c.kind='booking'
  JOIN messages m ON m.dedupe_key='guest-thread-operation:' || c.id || ':${MONEY_REQUEST_MESSAGE}' || json_extract(b.rent_settings_json,'$.autopay.requested_key')
 WHERE b.id=? AND json_extract(b.rent_settings_json,'$.autopay.session_id')=?`, params: [bookingId, sessionId] })
const displayMoveInLines = (covers: Covered) => [...covers.filter(line => line.kind === 'deposit'), ...covers.filter(line => line.kind !== 'deposit')]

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

/** A request for money names no month: this is how its open invoice is named to `voidStayRentInvoices`. */
export const MONEY_REQUEST = ''

/** The stay as a request for `amountMinor` collects it: one amount for no one month, payable today, or with the deposit in it from the day the stay starts. */
async function requestState(db: DbClient, organizationId: string, bookingId: string, now: Date, { amountMinor, covers, movesIn, read }: { amountMinor: number; covers: Covered; movesIn?: boolean; read?: { booking: RentBooking; stay: StayMoneyFacts } }) {
  const [booking, stay] = read ? [read.booking, read.stay] : await Promise.all([rentBooking(db, organizationId, bookingId), readStayMoney(db, organizationId, bookingId)])
  if (!booking || !stay || stay.status !== 'confirmed' || isChannelManagedStay(stay) || stay.installments_json !== null) return null
  const today = localDateAt(now, stay.timezone)
  return { booking, stay, money: stayMoney(stay, stay, now), settings: rentSettings(booking.rent_settings_json),
    periods: [{ period_start: null, period_end: null, amount_minor: amountMinor, paid_minor: 0, due_on: movesIn || coversDeposit(covers) ? moveInDueOn(stay.check_in_date, today) : today }] }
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
  const description = period.period_start === null || period.period_end === null ? `${money.installments ? 'Rent' : 'Balance'} · ${booking.home_name}` : `Rent · ${longDate(period.period_start)} to ${longDate(period.period_end)}`
  const request = input.periodStart === null ? input.request : null
  // Stripe's page shows each thing the money is for. A month's own invoice is one line, and so is a request from before its lines had amounts.
  const lines = request?.covers.every(line => line.amount_minor) ? displayMoveInLines(request.covers).map(line => ({ amount: line.amount_minor!, description: [`${line.label} · ${booking.home_name}`, line.note].filter(Boolean).join(': ') })) : [{ amount, description }]
  if (lines.reduce((sum, line) => sum + line.amount, 0) !== amount) throw new Error(`The lines of a request for booking ${bookingId} do not add up to its amount`)
  const depositMinor = request ? depositPart({ request }) : 0
  // A month has one invoice of its own, and a tenant's authorization one for the money requested with it. One for other lines than are owed now is replaced.
  const rows = request && !authorization ? [] : await queryAll<Payment>(db, `SELECT * FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink}
    AND json_extract(price_snapshot_json,'$.installment.period_start') IS ? ${authorization ? "AND json_extract(price_snapshot_json,'$.autopay_session_id')=?" : ''} ORDER BY created_at DESC, id DESC`,
  [organizationId, bookingId, periodStart, ...(authorization ? [authorization.sessionId] : [])])
  const own = request ? rows.find(row => sameLines((JSON.parse(row.price_snapshot_json) as RentSnapshot).request?.covers ?? [], request.covers)) : rows[0]
  const superseded = await supersededRent(env, request ? authorization ? rows.filter(row => row !== own) : request.replacing ?? [] : [])
  // A request repeated under its key is the same invoice at Stripe; once the amount, the guest or the reservation has changed it is a new one.
  let id = own?.id ?? (request?.key ? await creationRequestHash([organizationId, bookingId, request.key, amount, lines, email, booking.guest_name, booking.version, booking.rent_settings_json, money.paid_minor]) : crypto.randomUUID())
  let invoice: Stripe.Invoice
  const arm = async (draft: Stripe.Invoice) => {
    if (draft.status !== 'draft' || draft.auto_advance) return draft
    const dueAt = Math.floor(rentChargedAt(period.due_on, stay.timezone) / 1000)
    const scheduled = (periodStart === null && !request?.movesIn && period.due_on <= today) || dueAt * 1000 <= now.getTime()
      ? await stripe.invoices.finalizeInvoice(draft.id, { auto_advance: true }, account)
      : await stripe.invoices.update(draft.id, { auto_advance: true, automatically_finalizes_at: dueAt }, { ...account, idempotencyKey: `rent-schedule:${id}` })
    if (scheduled.status === 'draft' && !scheduled.auto_advance) throw new HTTPError({ statusCode: 409, message: 'We couldn’t schedule or start collecting this payment. Check the payment before continuing.' })
    return scheduled
  }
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
    await closeSuperseded(db, env, organizationId, superseded)
  } else {
    const months = request ? coveredMonths(request.covers) : JSON.stringify([periodStart])
    const supersededIds = JSON.stringify(superseded.map(({ row }) => row.id))
    const replaced = request?.replacing || !(request || authorization) ? [] : await replaceableRent(db, env, organizationId, bookingId, months, supersededIds)
    const customer = authorization?.customer ?? (await stripe.customers.create({ ...(email ? { email } : {}),
      ...(booking.guest_name ? { name: booking.guest_name } : {}), metadata: { [BOOKING_KEY]: bookingId } },
    { ...account, idempotencyKey: `rent-customer:${id}` })).id
    const { fee_mode: feeMode } = seller
    const create = async () => {
      const created = await stripe.invoices.create({
        customer, currency: stay.currency.toLowerCase(), pending_invoice_items_behavior: 'exclude', description,
        ...(authorization ? { collection_method: 'charge_automatically', auto_advance: false, default_payment_method: authorization.paymentMethod }
          : { collection_method: 'send_invoice', auto_advance: false,
              ...(period.due_on > today ? { due_date: Math.floor(localDateTimeToInstant(period.due_on, '23:59', stay.timezone, 'compatible').getTime() / 1000) } : { days_until_due: 0 }) }),
        metadata: { [BOOKING_KEY]: bookingId, blawby_payment_id: id, blawby_rent_link: '1',
          ...(period.period_start === null || period.period_end === null ? {} : { blawby_period_start: period.period_start, blawby_period_end: period.period_end }) },
      }, { ...account, idempotencyKey: `rent-invoice:${id}` })
      for (const [index, line] of lines.entries()) await stripe.invoiceItems.create({ invoice: created.id, customer, currency: stay.currency.toLowerCase(), ...line },
        { ...account, idempotencyKey: index ? `rent-item:${id}:${index}` : `rent-item:${id}` })
      // The fee is on what the business earns: the deposit is the guest's money.
      return paymentFeeMode({ fee_mode: feeMode }) === 'standard' && amount > depositMinor ? setInvoiceApplicationFee(stripe, created.id, account.stripeAccount, undefined, depositMinor) : stripe.invoices.retrieve(created.id, {}, account)
    }
    invoice = await create()
    // Stripe answers the key of a request that could not be saved with the invoice voided then: the next attempt is named after it.
    while (invoice.status === 'void') {
      id = await creationRequestHash([id, invoice.id])
      invoice = await create()
    }
    if (!authorization && invoice.status === 'draft') invoice = await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: false }, account)
    const snapshot = JSON.stringify({ fee_mode: feeMode, fee_terms_version: seller.fee_terms_version, rent_link: true, ...(authorization ? { autopay_session_id: authorization.sessionId } : {}), title: description,
      installment: { period_start: periodStart, period_end: period.period_end }, ...(request ? { request: { key: request.key, covers: request.covers } } : {}), invoice_id: invoice.id })
    const stamp = now.toISOString()
    const queries: BatchQuery[] = [
      receiptsAre(organizationId, bookingId, money.payments),
      ...superseded.map(({ row }) => mustExist('SELECT 1 FROM payments WHERE id=? AND captured_amount=0', [row.id])),
      { query: `INSERT INTO payments (id,organization_id,buyer_user_id,stripe_account_id,livemode,subject_type,subject_id,location_id,currency,amount,price_snapshot_json,created_at,updated_at)
         SELECT ?,?,?,?,?,'booking',?,?,?,?,?,?,?
         WHERE NOT EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentForMonths} AND id NOT IN (SELECT old.value FROM json_each(?) old))
         AND EXISTS (SELECT 1 FROM bookings WHERE organization_id=? AND id=? AND version=? AND status='confirmed' AND rent_settings_json IS ${request?.withdraw ? "json_remove(?, '$.autopay')" : '?'})
         AND ? = (SELECT coalesce(sum(captured_amount-refunded_amount),0) FROM payments WHERE organization_id=? AND subject_type='booking' AND subject_id=?)`,
        params: [id, organizationId, booking.user_id, account.stripeAccount, Number(setup.livemode), bookingId, booking.location_id, stay.currency, amount, snapshot, stamp, stamp,
          organizationId, bookingId, months, supersededIds, organizationId, bookingId, booking.version, booking.rent_settings_json,
          money.online_payments.reduce((sum, entry) => sum + entry.captured_minor - entry.refunded_minor, 0), organizationId, bookingId] },
      ...request?.receipt ?? [],
      ...(depositMinor ? [depositStillOwed(organizationId, bookingId, depositMinor)] : []),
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
      finish: () => closeSuperseded(db, env, organizationId, superseded, { row: { id, livemode: Number(setup.livemode), stripe_account_id: account.stripeAccount, price_snapshot_json: snapshot }, invoice }),
    })
  }
  return authorization ? arm(invoice) : invoice
}

/**
 * Puts a new page to pay on in the place of the old ones: each is closed and forgotten first, then the new one is saved.
 * When the guest has paid an old one meanwhile, nothing is saved and its row stays for Stripe's payment to land on.
 * A message that was saved but not delivered is still the way to pay, so the new page stands and its failure is reported.
 * What the save itself supersedes stays payable until it has committed: `finish` closes that, and only then.
 */
async function replacePayPage({ db, commit, committed, undo, retire, finish }: { db: DbClient; commit: () => Promise<void>; committed: BatchQuery; undo?: () => Promise<unknown>; retire: () => Promise<void>; finish?: () => Promise<void> }) {
  try {
    await retire()
    await commit()
  } catch (error) {
    const failure = rentChanged(error)
    try {
      await (await queryFirst(db, committed.query, committed.params) ? finish : undo)?.()
    } catch (undoError) {
      // What stopped the request is what the host reads; the page that could not be closed goes with it to the error log.
      if (!(failure instanceof Error)) throw new AggregateError([failure, undoError], 'A payment page that was replaced could not be closed', { cause: undoError })
      failure.cause = new AggregateError([failure.cause, undoError].filter(Boolean), 'A payment page that was replaced could not be closed')
    }
    throw failure
  }
  await finish?.()
}

/** Stops its batch, so nothing of it is written, unless `query` finds a row. */
const mustExist = (query: string, params: unknown[]): BatchQuery => ({ query: `SELECT CASE WHEN EXISTS (${query}) THEN 1 ELSE json_extract('{}', 'RENT_PAYMENT_CHANGED') END`, params })

/** Stops the batch of a request for the deposit unless at least `minor` of it is still to be received. */
const depositStillOwed = (organizationId: string, bookingId: string, minor: number) => mustExist(
  `SELECT 1 FROM bookings b WHERE b.organization_id=? AND b.id=? AND b.deposit_minor - ${depositReceivedSql('b.organization_id', 'b.id')} >= ?`, [organizationId, bookingId, minor])

const rentChanged = (error: unknown, message = 'Rent changed while the payment link was being opened. Reload the reservation.') => receiptsChanged(error)
  || (error instanceof Error && /RENT_PAYMENT_CHANGED|DEPOSIT_IN_USE|DEPOSIT_TERMS_CHANGED/u.test(error.message)) ? new HTTPError({ statusCode: 409, message, cause: error }) : error
/** Another write changed the deposit or opened a request for it first, so this one wrote nothing. */
export const depositChanged = (error: unknown): never => { throw rentChanged(error, 'The deposit or its payment request changed at the same time. Reload the reservation and try again.') }

function rentInvoiceProcessing(invoice: Stripe.Invoice) {
  return invoice.payments?.data.some(({ payment }) => typeof payment.payment_intent === 'object'
    && ['processing', 'requires_capture', 'succeeded'].includes(payment.payment_intent?.status ?? ''))
}

/**
 * The money already requested that pays toward this month: its page while it
 * can be paid, the time Stripe charges it on the payment method the guest
 * saved, `settling` once the guest has paid or authorized it, or `closed` when its invoice was closed in Stripe's own dashboard.
 */
async function openRequestFor(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, periodStart: string): Promise<{ pay_url: string; requested_minor: number } | { scheduled_at: number; requested_minor: number } | 'settling' | 'closed' | null> {
  const row = await queryFirst<Payment>(db, `SELECT * FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentForMonths}
    AND json_extract(price_snapshot_json,'$.installment.period_start') IS NULL`, [organizationId, bookingId, JSON.stringify([periodStart])])
  if (row) {
    const { invoice_id: invoiceId } = JSON.parse(row.price_snapshot_json) as RentSnapshot
    const invoice = await paymentsStripe(env, Boolean(row.livemode)).invoices.retrieve(invoiceId, { expand: ['payments.data.payment.payment_intent'] }, { stripeAccount: row.stripe_account_id })
    if (invoice.status === 'paid' || rentInvoiceProcessing(invoice)) return 'settling'
    if (invoice.status === 'draft' && invoice.auto_advance && invoice.automatically_finalizes_at) return { scheduled_at: invoice.automatically_finalizes_at, requested_minor: row.amount }
    return invoice.status === 'open' && invoice.hosted_invoice_url ? { pay_url: invoice.hosted_invoice_url, requested_minor: row.amount } : 'closed'
  }
  const booking = await rentBooking(db, organizationId, bookingId)
  const autopay = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (!autopay?.requested_minor || autopay.activated_at || !autopay.requested_covers?.some(due => due.kind === 'rent' && due.period_start === periodStart)) return null
  const session = await paymentsStripe(env, autopay.livemode).checkout.sessions.retrieve(autopay.session_id, {}, { stripeAccount: autopay.stripe_account_id })
  if (session.status === 'complete') return 'settling'
  return session.status === 'open' && session.url ? { pay_url: moveInPageUrl(env, bookingId, session.id), requested_minor: autopay.requested_minor } : null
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

/** Retire the payable invoice before the ledger changes underneath it. */
export async function voidStayRentInvoices(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, bookingId: string, periodStart: string | null, sessionId: string | null = null) {
  const rows = await queryAll<OpenRentRow>(db,
    `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
     WHERE organization_id=? AND subject_id=? AND ${openRentLink}
       AND (? IS NULL OR coalesce(json_extract(price_snapshot_json, '$.installment.period_start'), '${MONEY_REQUEST}')=?)
       AND (? IS NULL OR json_extract(price_snapshot_json, '$.autopay_session_id')=?)
     ORDER BY json_extract(price_snapshot_json, '$.installment.period_start') DESC`,
    [organizationId, bookingId, periodStart, periodStart, sessionId, sessionId])
  const open = await Promise.all(rows.map(row => rentAtStripe(env, row)))
  // Stripe does not void an invoice with a payment under way (https://docs.stripe.com/invoicing/partial-payments). When autopay stops, its row waits for that payment's event.
  if (sessionId === null && open.some(entry => entry.settling)) throw new HTTPError({ statusCode: 409, message: 'The guest’s payment is processing. Wait for it, then reload the reservation and try again.' })
  for (const entry of open) if (!entry.settling) await closeReplacedRent(db, env, organizationId, entry)
}

/**
 * The invoices a receipt recorded or removed for this month replaces, and the money requested with it; every open one when the month is null.
 * `until` keeps to those the receipt found, for the same change run again. Refused, with nothing changed, while the guest is paying any of them.
 */
export async function rentReplacedByReceipt(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, periodStart: string | null, until: string | null = null): Promise<OpenRent[]> {
  const rows = await queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
    WHERE organization_id=? AND subject_id=? AND ${openRentLink} AND (? IS NULL OR created_at<=?)
      AND (? IS NULL OR coalesce(json_extract(price_snapshot_json, '$.installment.period_start'), '${MONEY_REQUEST}') IN (?, '${MONEY_REQUEST}')) ORDER BY created_at, id`,
  [organizationId, bookingId, until, until, periodStart, periodStart])
  const open = await Promise.all(rows.map(row => rentAtStripe(env, row)))
  // Stripe does not void an invoice with a payment under way (https://docs.stripe.com/invoicing/partial-payments).
  if (open.some(entry => entry.settling)) throw new HTTPError({ statusCode: 409, message: 'The guest’s payment is processing. Wait for it, then reload the reservation and try again.' })
  return open
}

/** Stops a change to the deposit while a request the change did not read would still collect it as it was. */
export function depositRequestsClosed(organizationId: string, bookingId: string, superseded: OpenRentRow[] = []): BatchQuery {
  return mustExist(`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${hostedDepositRequest}
    AND id NOT IN (SELECT old.value FROM json_each(?) old))`, [organizationId, bookingId, JSON.stringify(superseded.map(row => row.id))])
}

type OpenRentRow = Pick<Payment, 'id' | 'livemode' | 'stripe_account_id' | 'price_snapshot_json'>

/** An invoice Stripe has closed can no longer be paid, so its row goes at once. */
const forgetRent = (db: DbClient, organizationId: string, payment: OpenRentRow) =>
  execute(db, 'DELETE FROM payments WHERE organization_id=? AND id=? AND captured_amount=0', [organizationId, payment.id])

type OpenRent = { row: OpenRentRow; invoice: Stripe.Invoice }

async function rentAtStripe(env: Parameters<typeof paymentsStripe>[0], row: OpenRentRow): Promise<OpenRent & { settling: boolean }> {
  const { invoice_id: invoiceId } = JSON.parse(row.price_snapshot_json) as RentSnapshot
  const invoice = await paymentsStripe(env, Boolean(row.livemode)).invoices.retrieve(invoiceId, { expand: ['payments.data.payment.payment_intent'] }, { stripeAccount: row.stripe_account_id })
  return { row, invoice, settling: invoice.status === 'paid' || Boolean(rentInvoiceProcessing(invoice)) }
}

/** What is open for these months, for the page that replaces it. Refused, with nothing changed, while the guest is paying any of it. */
async function replaceableRent(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, months: string, superseded = '[]'): Promise<OpenRent[]> {
  const open = await Promise.all((await queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
    WHERE organization_id=? AND subject_id=? AND ${openRentForMonths} AND id NOT IN (SELECT old.value FROM json_each(?) old) ORDER BY created_at, id`, [organizationId, bookingId, months, superseded])).map(row => rentAtStripe(env, row)))
  if (open.some(entry => entry.settling)) throw new HTTPError({ statusCode: 409, message: 'The guest’s payment is processing. Wait for it before you request money again.' })
  return open
}

/** The requests a change is about to replace. Refused, with nothing changed, while the guest is paying any of them. */
async function supersededRent(env: CloudflareEnv, rows: OpenRentRow[]): Promise<OpenRent[]> {
  const open = await Promise.all(rows.map(row => rentAtStripe(env, row)))
  if (open.some(entry => entry.settling)) throw new HTTPError({ statusCode: 409, message: 'The guest’s payment is processing. Wait for it before you change the deposit.' })
  return open
}

/**
 * Closes what a saved change replaced. One Stripe could not close keeps its row, so it is still shown as payable.
 * When the guest has just paid it, the request that took its place is closed instead: they are not asked twice.
 */
export async function closeSuperseded(db: DbClient, env: CloudflareEnv, organizationId: string, superseded: OpenRent[], replacement?: OpenRent) {
  for (const open of superseded) {
    try {
      await closeReplacedRent(db, env, organizationId, open)
    } catch (error) {
      if (!(await rentAtStripe(env, open.row)).settling) throw error
      if (replacement) await closeReplacedRent(db, env, organizationId, replacement)
      throw new HTTPError({ statusCode: 409, message: 'The guest paid the earlier request while this was being saved. Reload the reservation to see what was paid.', cause: error })
    }
  }
}

const hostedDepositRows = (db: DbClient, organizationId: string, bookingId: string) => queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
  WHERE organization_id=? AND subject_id=? AND ${hostedDepositRequest} ORDER BY created_at DESC, id DESC`, [organizationId, bookingId])
const authorizedRequestRows = (db: DbClient, organizationId: string, bookingId: string, sessionId: string) => queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments
  WHERE organization_id=? AND subject_id=? AND ${openRentLink} AND json_type(price_snapshot_json,'$.request') IS NOT NULL AND json_extract(price_snapshot_json,'$.autopay_session_id')=?`, [organizationId, bookingId, sessionId])

/** Refuses a change to the deposit the tenant's authorization cannot follow, before anything is written. */
export async function authorizedDepositReady(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, autopay: RentSettings['autopay'], owedMinor: number) {
  if (!autopay?.activated_at || autopay.stopping_at || !coversDeposit(autopay.requested_covers ?? [])) return
  await supersededRent(env, await authorizedRequestRows(db, organizationId, bookingId, autopay.session_id))
  if (owedMinor > depositPart({ request: { covers: autopay.requested_covers } }) && !await queryFirst(db, authorizedRequestPaid, [organizationId, bookingId, autopay.session_id])) {
    throw new HTTPError({ statusCode: 409, message: 'The tenant needs to approve the revised move-in costs before this receipt can be removed.' })
  }
}

/**
 * Brings Stripe in line with a deposit as it is saved: requests it replaced are closed, and the charge scheduled
 * for the day the stay starts is for what is owed now. Run again, it finishes what Stripe refused the first time.
 */
export async function settleDepositRequests(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string) {
  const [rows, deposit, booking] = await Promise.all([hostedDepositRows(db, organizationId, bookingId), queryFirst<DepositNow>(db, depositNowQuery(bookingId).query, [bookingId]), rentBooking(db, organizationId, bookingId)])
  const stale = rows.filter((row, index) => index > 0 || depositPart(JSON.parse(row.price_snapshot_json)) > (deposit?.owed ?? 0))
  await closeSuperseded(db, env, organizationId, await supersededRent(env, stale))
  const autopay = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (coversDeposit(autopay?.requested_covers ?? [])) await refreshRentAutopay(db, env, organizationId, bookingId, null)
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
  await execute(db, "UPDATE bookings SET rent_settings_json=json_remove(rent_settings_json,'$.autopay') WHERE organization_id=? AND id=? AND json_extract(rent_settings_json,'$.autopay.session_id')=?", [organizationId, bookingId, autopay.session_id])
}

/** Stops a write while an invoice other than those it replaces is open. */
export function rentInvoicesClosed(organizationId: string, bookingId: string, periodStart: string | null, superseded: OpenRent[] = []): BatchQuery {
  return {
    query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink}
      AND (? IS NULL OR coalesce(json_extract(price_snapshot_json, '$.installment.period_start'), '${MONEY_REQUEST}') IN (?, '${MONEY_REQUEST}'))
      AND id NOT IN (SELECT old.value FROM json_each(?) old))
      THEN json_extract('{}', 'RENT_PAYMENT_CHANGED') ELSE 1 END`,
    params: [organizationId, bookingId, periodStart, periodStart, JSON.stringify(superseded.map(({ row }) => row.id))],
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

/** Configure the draft from Stripe's collectible amount, less the deposit in it, before allowing it to advance. */
export async function setInvoiceApplicationFee(stripe: Stripe, invoiceId: string, stripeAccount: string, finalizeAt?: number, depositMinor = 0) {
  const account = { stripeAccount }
  const invoice = await stripe.invoices.retrieve(invoiceId, {}, account)
  if (invoice.status !== 'draft') return invoice
  if (invoice.automatic_tax.enabled) throw new Error('A Stripe Tax invoice must finalize before its payment fee is calculated')
  return stripe.invoices.update(invoiceId, {
    application_fee_amount: paymentApplicationFee('standard', invoice.amount_due - depositMinor),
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
  const requestLines = rentLink ? (firstSnapshot.request as RentSnapshot['request'])?.covers ?? [] : []
  const [depositMinor, feeMinor] = (['deposit', 'fee'] as const).map(kind => requestLines.reduce((sum, line) => sum + (line.kind === kind ? line.amount_minor ?? 0 : 0), 0)) as [number, number]
  await recordPaidInvoice(db, stripe, env, invoice, {
    organizationId, stripeAccount, livemode: first.livemode, subjectType: 'booking', subjectId: bookingId, buyerUserId: first.buyer_user_id, locationId: first.location_id, currency: first.currency,
    snapshot: { title: invoice.description, fee_mode: paymentFeeMode(firstSnapshot), fee_terms_version: firstSnapshot.fee_terms_version, ...(!rentLink ? { checkout_payment_id: first.id } : { rent_link: true, autopay_session_id: firstSnapshot.autopay_session_id, request: firstSnapshot.request }), installment: { period_start: periodStart, period_end: invoice.metadata?.blawby_period_end } },
    ...(rentLink ? { pendingPaymentId: first.id } : {}),
  }, (paymentId, applied) => [receiptsAre(organizationId, bookingId, JSON.parse(stay.offline_payments_json)), ...stayMoneyTaskQueries(organizationId, {
    // The month this invoice paid is paid on Today, once, with the payment that records it.
    ...stay, online_payments_json: JSON.stringify([...JSON.parse(stay.online_payments_json) as unknown[], { period_start: periodStart, requested: rentLink && periodStart === null, captured_minor: invoice.amount_paid, refunded_minor: 0, deposit_minor: depositMinor, fee_minor: feeMinor }]),
  }, new Date().toISOString(), { query: `EXISTS (${applied.query})`, params: applied.params }),
  // The deposit is held from the same write that records its payment.
  ...(depositMinor ? [...depositPaidQueries({ organizationId, bookingId, paymentId, amountMinor: depositMinor, currency: first.currency, paidAt: new Date((invoice.status_transitions.paid_at ?? invoice.created) * 1000).toISOString(), timezone: stay.timezone }, applied),
    depositTaskQuery(organizationId, { sql: '?', params: [bookingId] }, new Date().toISOString())] : [])])
  // The later months a request paid toward are charged for what they still owe, where the tenant authorized it.
  if (rentLink && periodStart === null) await refreshRentAutopay(db, env, organizationId, bookingId, null)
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
  const feeMode = paymentFeeMode(subject.snapshot), depositMinor = depositPart(subject.snapshot)
  if ((charge.application_fee_amount ?? 0) !== paymentApplicationFee(feeMode, invoice.amount_paid - depositMinor)) throw new Error(`Paid invoice ${invoice.id} has an incorrect application fee`)
  const billingFx = feeMode === 'separate' ? await quotePaymentsBillingFx(stripe, subject.currency as Parameters<typeof quotePaymentsBillingFx>[1]) : undefined
  const id = subject.pendingPaymentId ?? crypto.randomUUID()
  const tax = (invoice.total_taxes ?? []).reduce((sum, entry) => sum + entry.amount, 0)
  // How long a deposit can be refunded depends on how it was paid (shared/deposits.ts).
  const snapshot = { ...subject.snapshot, invoice_id: invoice.id, billing_fx: billingFx, ...(depositMinor ? { payment_method_type: charge.payment_method_details?.type } : {}) }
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
    if (rentInvoiceProcessing(await stripe.invoices.retrieve(id, { expand: ['payments.data.payment.payment_intent'] }, account))) {
      throw new HTTPError({ statusCode: 409, message: 'The guest’s payment is processing. Wait for it, then reload the reservation and try again.' })
    }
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
    extra: queries.length ? [...queries, mustExist('SELECT 1 FROM messages WHERE dedupe_key=?', [operationDedupeKey({ threadId, idempotencyKey })])] : undefined })
  if (!outcome.ok) throw new HTTPError({ statusCode: 502, message: input.failure, data: outcome })
}

export async function replaceDepositRequest(db: DbClient, env: CloudflareEnv, input: {
  organizationId: string; bookingId: string; actorId: string; receivedMinor: number; receipt: BatchQuery[]
} & ({ receiptKey: string; terms?: never } | { receiptKey?: never; terms: { amount: number | null; nonrefundable: number | null } })): Promise<boolean> {
  const { organizationId, bookingId, actorId, receiptKey, receivedMinor, receipt } = input
  const [rows, booking] = await Promise.all([hostedDepositRows(db, organizationId, bookingId), rentBooking(db, organizationId, bookingId)])
  const [previous] = rows
  if (!previous || !booking) return false
  const stay = await readStayMoney(db, organizationId, bookingId)
  if (!stay || !isCurrencyCode(stay.currency)) throw new Error('The hosted deposit request has no stay currency')
  const deposit = await queryFirst<DepositNow>(db, depositNowQuery(bookingId).query, [bookingId])
  if (!deposit) throw new Error('The hosted deposit request has no deposit terms')
  const existing = (JSON.parse(previous.price_snapshot_json) as RentSnapshot).request?.covers
  if (!existing) throw new Error('The deposit request has no payment lines')
  const received = deposit.received + receivedMinor
  const revised = input.terms ?? { amount: deposit.deposit_minor, nonrefundable: deposit.terms }
  const owed = Math.max(0, (revised.amount ?? 0) - received)
  const rent = existing.filter(line => line.kind === 'rent')
  const fees = existing.filter(line => line.kind === 'fee')
  const covers: Covered = [...rent, ...(owed ? [{ kind: 'deposit' as const, period_start: null, label: depositLabel('stay'),
    amount_minor: owed, note: nonrefundableNote(revised.nonrefundable, received, stay.currency) }] : []), ...fees]
  const amountMinor = covers.reduce((sum, line) => sum + line.amount_minor!, 0)
  const unchanged = mustExist(`SELECT 1 FROM (${depositNowQuery(bookingId).query})
     WHERE organization_id=? AND deposit_minor IS ? AND terms IS ? AND received=?`,
  [bookingId, organizationId, deposit.deposit_minor, deposit.terms, deposit.received])
  const applied = mustExist(`SELECT 1 FROM (${depositNowQuery(bookingId).query}) WHERE organization_id=? AND received=? AND deposit_minor IS ? AND terms IS ?`,
    [bookingId, organizationId, received, revised.amount, revised.nonrefundable])
  if (JSON.stringify(covers) === JSON.stringify(existing)) {
    await executeBatch(db, [unchanged, ...receipt, applied, depositRequestsClosed(organizationId, bookingId, rows)], { operation: 'Record the deposit receipt change' }).catch(depositChanged)
    return true
  }
  if (!amountMinor) {
    const superseded = await supersededRent(env, rows)
    await executeBatch(db, [unchanged, ...receipt, applied, depositRequestsClosed(organizationId, bookingId, rows)], { operation: 'Record the deposit and close the paid request' }).catch(depositChanged)
    await closeSuperseded(db, env, organizationId, superseded)
    return true
  }
  const key = input.terms ? `deposit-terms:${await creationRequestHash([previous.id, revised])}` : `deposit-receipt:${receivedMinor < 0 ? 'removed' : 'recorded'}:${receiptKey}`
  const idempotencyKey = MONEY_REQUEST_MESSAGE + key
  const money = (minor: number) => formatMinorAmount(minor, stay.currency, 'en')
  const pay = `Pay ${money(amountMinor)}`
  const lines = displayMoveInLines(covers).map(line => `${line.label}: ${[money(line.amount_minor!), line.note].filter(Boolean).join(', ')}`)
  await rentInvoice(db, env, { organizationId, bookingId, allowFuture: true, periodStart: null, request: {
    key, amountMinor, covers, movesIn: true, replacing: rows, read: { booking, stay }, receipt: [unchanged, ...receipt, applied],
    commit: async (url, queries) => sendPaymentPage(db, env, {
      organizationId, booking, idempotencyKey, actorUserId: actorId,
      body: `${receivedMinor > 0 ? 'We recorded part of your move-in costs as paid.' : 'We updated your move-in payment request.'} Here’s what’s left for ${booking.home_name}.\n${lines.join('\n')}\n\n${pay}:\n${url}`,
      facts: { links: [{ label: pay, url }] }, queries, failure: 'The updated payment request could not be sent to the guest.',
    }),
  } })
  return true
}

export async function resendHostedDepositReceipt(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, receiptKey: string) {
  const key = `deposit-receipt:recorded:${receiptKey}`
  const open = await queryFirst(db, `SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink}
    AND json_extract(price_snapshot_json,'$.request.key')=?`, [organizationId, bookingId, key])
  if (!open) return
  const booking = await rentBooking(db, organizationId, bookingId)
  if (!booking) throw new Error('The replacement deposit request has no stay')
  const idempotencyKey = MONEY_REQUEST_MESSAGE + key
  const message = await findMessageByDedupeKey(db, operationDedupeKey({ threadId: booking.conversation_id, idempotencyKey }))
  if (message?.body) await sendPaymentPage(db, env, {
    organizationId, booking, idempotencyKey, actorUserId: message.author_user_id ?? undefined, body: message.body,
    failure: 'The updated payment request could not be sent to the guest.',
  })
}

/** The tenant's page for what they are asked to pay and authorize. Its session ID is what lets them read it. */
const moveInPageUrl = (env: CloudflareEnv, bookingId: string, sessionId: string) => `${platformOrigin(env)}/rent-autopay?booking_id=${bookingId}&session_id=${sessionId}`

export async function inviteRentAutopay(db: DbClient, env: CloudflareEnv, input: {
  organizationId: string; bookingId: string; periodStart: string; idempotencyKey: string; reviewKey: string
  /** Money asked for with the invitation: Stripe charges it once the tenant saves a payment method. */
  request?: { amountMinor: number; covers: Covered; owedMinor: number; message: string; note?: string; actorUserId?: string; /** The day it is charged. */ dueOn: string }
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
  const chargedLater = input.request && input.request.dueOn > today ? longDate(input.request.dueOn) : null
  const dueText = requestMinor ? `${formatMinorAmount(requestMinor, stay.currency, 'en')} is charged ${chargedLater ? `on ${chargedLater}` : 'today'}.` : 'Nothing is charged today.'
  const pay = input.request ? `Pay ${formatMinorAmount(requestMinor, stay.currency, 'en')}` : 'Save your payment method'
  const invite = (url: string, queries?: BatchQuery[]) => sendPaymentPage(db, env, { organizationId, booking, queries, failure: 'The automatic payment invitation could not be emailed.',
    facts: { links: [{ label: pay, url }], request_note: input.request?.note },
    ...(input.request ? { actorUserId: input.request.actorUserId, idempotencyKey: MONEY_REQUEST_MESSAGE + idempotencyKey } : { idempotencyKey: `rent-autopay:${bookingId}:${idempotencyKey}:email` }),
    body: input.request
      ? `${input.request.message}\n\n${pay}:\n${url}\n\n${chargedLater ? `Save your payment method now. We charge it on ${chargedLater}, then charge` : 'We charge this when you save your payment method, then charge'} later rent on the date it is due. This link works for 24 hours.`
      : `Set up automatic rent payments for ${booking.home_name} starting ${longDate(first.due_on)}. Stripe will ask you to authorize future payments. Nothing is charged when you save your payment method.\n\n${pay}:\n${url}` })
  if (session?.url) await invite(moveInPageUrl(env, bookingId, session.id))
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
      success_url: moveInPageUrl(env, bookingId, '{CHECKOUT_SESSION_ID}'),
      cancel_url: moveInPageUrl(env, bookingId, '{CHECKOUT_SESSION_ID}'),
      custom_text: { submit: { message: `Save your payment method to authorize monthly rent for ${booking.home_name} starting ${longDate(first.due_on)}. ${scheduleText} ${ongoing ? 'The schedule continues until automatic payments are stopped.' : `The authorization ends ${longDate(settings.rent_schedule?.last_due_on ?? stay.check_out_date)}.`} Payments already recorded reduce what is charged. ${dueText} Contact ${booking.organization_name} to stop automatic payments.` } },
    }, { ...account, idempotencyKey: `${scope}:checkout` })
    const { id, url } = session
    if (!url) throw new Error('Stripe did not provide the rent enrollment URL')
    const enrolled: BatchQuery = { query: "SELECT 1 FROM bookings WHERE organization_id=? AND id=? AND json_extract(rent_settings_json,'$.autopay.session_id')=?", params: [organizationId, bookingId, id] }
    const superseded = autopay && autopay.session_id !== id ? autopay : null
    await replacePayPage({ db, committed: enrolled,
      commit: () => invite(moveInPageUrl(env, bookingId, id), [
        receiptsAre(organizationId, bookingId, state.money.payments),
        mustExist(`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentForMonths})`, [organizationId, bookingId, months]),
        rentSettingQuery({ organizationId, bookingId, version: booking.version, key: 'autopay', expectedSession: superseded ? null : autopay?.session_id ?? null,
          value: { session_id: id, stripe_account_id: stripeAccount, livemode, period_start: periodStart,
            ...(input.request ? { requested_minor: requestMinor, requested_owed_minor: input.request.owedMinor, requested_key: idempotencyKey, requested_covers: input.request.covers } : {}) } }),
        mustExist(enrolled.query, enrolled.params ?? []),
        ...(input.request && depositPart({ request: input.request }) ? [depositStillOwed(organizationId, bookingId, depositPart({ request: input.request }))] : []),
      ]),
      retire: async () => {
        for (const open of replaced) await closeReplacedRent(db, env, organizationId, open)
        // An open page still asks for what the lease owed when it was sent.
        if (superseded) await closeEnrollment(db, env, organizationId, bookingId, superseded, old)
      } })
  }
  return { invitation_sent: true }
}

/** What `minor` of rent or a balance pays, by the ledger's own order, the oldest unpaid month first; and all that is owed for what it touches. */
function rentLines(stay: StayMoneyFacts, minor: number, now: Date): { covers: Covered; owedMinor: number } {
  const after = new Map(stayDues(stay, moneyWithRequest(stay, stay, minor, now), now).map(due => [due.key, due.owed_minor]))
  const covered = stayDues(stay, stayMoney(stay, stay, now), now).filter(due => (after.get(due.key) ?? 0) < due.owed_minor)
  return { covers: covered.map(due => ({ kind: 'rent', period_start: due.period_start, label: due.label, note: null, amount_minor: due.owed_minor - (after.get(due.key) ?? 0) })),
    owedMinor: covered.reduce((sum, due) => sum + due.owed_minor, 0) }
}

/**
 * Request money from the guest of a stay the business entered, in one message
 * in their conversation. `amountMinor` is everything due to date, or before
 * anything is due the next to fall due, unless the
 * host names another amount, up to all the stay still owes. A lease with later
 * months at a monthly rate also asks for the authorization to collect them,
 * when the amount covers everything due.
 *
 * With the deposit it asks for the move-in costs (#2839): rent, the deposit
 * and one-time charges as the lines of one charge, due the day the stay starts.
 * The tenant cannot pay before then, and a page to pay on can be paid as soon
 * as it is sent, so until that day it goes out only as an authorization.
 */
export async function sendMoneyRequest(db: DbClient, env: CloudflareEnv, input: {
  organizationId: string; bookingId: string; idempotencyKey: string; /** Of the rent or balance. */ amountMinor?: number; /** Asked for when nothing else is owed, unless the host says. */ deposit?: boolean
  charges?: { label: string; note: string | null; amount_minor: number }[]; note?: string; actorUserId?: string
}) {
  const { organizationId, bookingId, idempotencyKey, actorUserId } = input
  const now = new Date()
  // The reservation's version is read before its money, so a change to either since then stops the write.
  const booking = await rentBooking(db, organizationId, bookingId)
  const [row, setup] = await Promise.all([readUnpaidRow(db, organizationId, bookingId), readStripeCheckoutSetup(db, organizationId, env)])
  const refused = (refusal: MoneyRequestRefusal) => new HTTPError({ statusCode: 409, message: moneyRequestRefusalText(refusal, 'en'), data: refusal === 'guest_email' ? { code: 'GUEST_UNREACHABLE', field: 'guest_email' } : { code: 'MONEY_NOT_REQUESTABLE', field: 'booking_id' } })
  if (!row || !booking || !isCurrencyCode(row.currency)) throw refused('stay')
  const { currency } = row
  const { autopay } = rentSettings(booking.rent_settings_json)
  const result = (amountMinor: number, covers: Covered, authorizes: boolean) => ({ booking_id: bookingId, money_requested: true, amount_minor: amountMinor, currency, covers: covers.map(due => due.label), deposit_minor: depositPart({ request: { covers } }), autopay_requested: authorizes })
  const page = { organizationId, booking, idempotencyKey: MONEY_REQUEST_MESSAGE + idempotencyKey, failure: 'The request could not be sent to the guest.' }

  // The key already made a request: the same one is returned, its message sent if it was not, and nothing is created.
  const message = await findMessageByDedupeKey(db, operationDedupeKey({ threadId: booking.conversation_id, idempotencyKey: page.idempotencyKey }))
  if (message) {
    const payment = await queryFirst<Payment>(db, `SELECT * FROM payments WHERE organization_id=? AND subject_type='booking' AND subject_id=?
      AND json_extract(price_snapshot_json,'$.request.key')=?`, [organizationId, bookingId, idempotencyKey])
    const covers = payment ? (JSON.parse(payment.price_snapshot_json) as RentSnapshot).request?.covers : autopay?.requested_key === idempotencyKey ? autopay.requested_covers : undefined
    const amountMinor = payment?.amount ?? autopay?.requested_minor
    if (!covers || !amountMinor || !message.body) throw new HTTPError({ statusCode: 409, message: 'This request was closed. Reload the reservation to request money again.' })
    const rest = covers.reduce((sum, line) => sum + (line.kind === 'rent' ? 0 : line.amount_minor ?? 0), 0)
    const fees = (lines: { label: string; note: string | null; amount_minor?: number }[]) => JSON.stringify(lines.map(line => [line.label, line.amount_minor, line.note]))
    if ((input.amountMinor !== undefined && input.amountMinor !== amountMinor - rest) || (input.deposit !== undefined && input.deposit !== coversDeposit(covers))
      || (input.charges && fees(input.charges) !== fees(covers.filter(line => line.kind === 'fee')))) throw new HTTPError({ statusCode: 409, message: 'This request was already sent for another amount or other charges.', data: { code: 'IDEMPOTENCY_CONFLICT', field: 'idempotency_key' } })
    await sendPaymentPage(db, env, { ...page, actorUserId: message.author_user_id ?? undefined, body: message.body })
    return result(amountMinor, covers, !payment)
  }

  // Everything that can refuse the request is asked before anything is closed or created.
  const { ask, refusal } = moneyRequest(row, setup.missing.length === 0, env, now)
  if (refusal) throw refused(refusal)
  const stay: StayMoneyFacts = { ...row, ...ledgerStay(row), currency }
  const rentMinor = input.amountMinor ?? ask.due_minor
  const money = (minor: number) => formatMinorAmount(minor, currency, 'en')
  const refuse = (text: string, field = 'amount_minor'): never => { throw new HTTPError({ statusCode: 422, message: text, data: { code: 'INVALID_STAY_FIELD', field } }) }
  const today = localDateAt(now, stay.timezone)
  const fees: Covered = (input.charges ?? []).map(charge => ({ kind: 'fee', period_start: null, ...charge }))
  if (input.deposit && !ask.deposit) throw refused(depositDue(row) ? 'start' : 'paid')
  const deposit = (input.deposit ?? !ask.due.length) ? ask.deposit : null
  const rent = rentLines(stay, rentMinor, now)
  const covers: Covered = [...rent.covers, ...(deposit ? [{ kind: 'deposit' as const, period_start: null, label: deposit.label, note: nonrefundableNote(row.deposit_nonrefundable_minor, row.deposit_received_minor, currency), amount_minor: deposit.owed_minor }] : []), ...fees]
  const amountMinor = rentMinor + (deposit?.owed_minor ?? 0) + fees.reduce((sum, line) => sum + line.amount_minor!, 0)
  if (rentMinor < 0) refuse('Request a whole amount.')
  if (amountMinor < ask.minimum_minor) refuse(`Stripe’s minimum charge amount is ${money(ask.minimum_minor)}.`)
  if (rentMinor > ask.owed_minor) refuse(`Request at most ${money(ask.owed_minor)}.`)
  for (const line of [rentMinor, ...fees.map(fee => fee.amount_minor!)]) if (line % ask.step_minor) refuse(`Request a multiple of ${money(ask.step_minor)}.`)
  const gap = ask.gaps.find(entry => rentMinor >= entry.from && rentMinor <= entry.to)
  if (gap) refuse(`Request ${gap.below ? `up to ${money(gap.below)}, or ` : ''}at least ${money(gap.above)}. We can’t charge what is left otherwise.`)
  const dueOn = deposit ? deposit.due_on : today
  const lease = ask.autopay && (rentMinor >= ask.due_minor || (!rentMinor && ask.due[0]!.due_on > today)) ? stayMoney(stay, stay, now).installments : null
  if (dueOn > today && !lease) throw refused('start')
  const text = [input.note, `${booking.organization_name} requested ${money(amountMinor)} for ${booking.home_name}.\n${displayMoveInLines(covers).map(line => `${line.label}: ${[money(line.amount_minor!), line.note].filter(Boolean).join(', ')}`).join('\n')}`].filter(Boolean).join('\n\n')
  const pay = `Pay ${money(amountMinor)}`
  if (lease) {
    await inviteRentAutopay(db, env, { organizationId, bookingId, periodStart: ask.due[0]!.period_start!, idempotencyKey, reviewKey: await rentReviewKey(booking.version, lease),
      request: { amountMinor, covers, owedMinor: rent.owedMinor, dueOn, message: text, note: input.note, actorUserId } })
  } else {
    // An invitation that asked for money too is replaced by this request; one for later rent alone stands.
    const pending = await pendingEnrollment(env, autopay?.activated_at ? undefined : autopay)
    const replaced = autopay?.requested_minor && !autopay.activated_at ? autopay : null
    await rentInvoice(db, env, { organizationId, bookingId, periodStart: null, request: { key: idempotencyKey, amountMinor, covers, read: { booking, stay },
      withdraw: replaced ? () => closeEnrollment(db, env, organizationId, bookingId, replaced, pending) : undefined, commit: async (url, queries) => {
      await sendPaymentPage(db, env, { ...page, actorUserId, body: `${text}\n\n${pay}:\n${url}`, facts: { links: [{ label: pay, url }], request_note: input.note }, queries })
    } } })
    // What this request does not ask for of the move-in costs is still charged when the stay starts.
    if (autopay?.activated_at && coversDeposit(autopay.requested_covers ?? []) && rentChargedAt(stay.check_in_date, stay.timezone) > now.getTime()) await refreshRentAutopay(db, env, organizationId, bookingId, null)
  }
  return result(amountMinor, covers, Boolean(lease))
}

export interface RentRequestPage {
  status: 'open' | 'scheduled' | 'processing' | 'failed' | 'paid' | 'saved' | 'expired'
  organization_name: string; home_name: string; currency: string; total_minor: number; due_on: string
  move_in: boolean
  /** A line stored before lines had amounts has none. */
  lines: { label: string; amount_minor: number | null; note: string | null }[]
  /** What the next payment after this one comes to, and the day it is charged. */
  rent: { amount_minor: number; starts_on: string } | null
  /** Stripe's page to save a payment method on, or to pay after a charge failed. */
  pay_url: string | null
}

/** What the tenant reads at the page they were sent: what is asked for, line by line, and where it stands. A request another took the place of says only that. */
export async function readRentRequestPage(db: DbClient, env: CloudflareEnv, bookingId: string, sessionId: string): Promise<RentRequestPage | { status: 'replaced' }> {
  const organization = { query: '(SELECT organization_id FROM bookings WHERE id=?)', params: [bookingId] }
  const [deposits, payments, bookings, stays, messages] = await executeBatch(db, [depositNowQuery(bookingId), { query: `SELECT * FROM payments WHERE organization_id=${organization.query} AND subject_type='booking' AND subject_id=?
    AND json_extract(price_snapshot_json,'$.autopay_session_id')=? AND json_type(price_snapshot_json,'$.request') IS NOT NULL ORDER BY created_at DESC LIMIT 1`, params: [bookingId, bookingId, sessionId] },
    rentBookingQuery(organization, bookingId), stayMoneyQuery(organization, bookingId), requestSentQuery(bookingId, sessionId)], { operation: 'Read a payment request' })
  const deposit = deposits!.results[0] as DepositNow | undefined, payment = payments!.results[0] as Payment | undefined
  const now = new Date()
  const state = deposit && rentStateFrom(bookings!.results[0], stays!.results[0], now)
  const autopay = state?.settings.autopay
  if (!state || !autopay || autopay.session_id !== sessionId) return { status: 'replaced' }
  const { booking, stay } = state
  const snapshot = payment && JSON.parse(payment.price_snapshot_json) as RentSnapshot & { request_failed_at?: string }
  const covers = snapshot?.request?.covers ?? withDepositNow(autopay.requested_covers ?? [], deposit, stay.currency)
  const today = localDateAt(now, stay.timezone)
  const moveIn = coversDeposit(autopay.requested_covers ?? [])
  const sent = (messages!.results[0] as { created_at: string } | undefined)?.created_at
  if (moveIn && !sent) throw new Error('The move-in request has no invitation message')
  const dueOn = moveIn ? moveInDueOn(stay.check_in_date, localDateAt(new Date(sent!), stay.timezone)) : today
  const total = payment?.amount ?? (covers.every(line => line.amount_minor) ? covers.reduce((sum, line) => sum + line.amount_minor!, 0) : autopay.requested_minor ?? 0)
  // What the rent asked for here leaves of each month, which is what is charged next.
  const rentMinor = payment?.captured_amount ? 0 : total - covers.reduce((sum, line) => sum + (line.kind === 'rent' ? 0 : line.amount_minor ?? 0), 0)
  const next = moneyWithRequest(stay, stay, rentMinor, now).installments?.find(period => period.period_start >= autopay.period_start && period.amount_minor > period.paid_minor && rentChargedAt(period.due_on, stay.timezone) > now.getTime())
  const stripe = paymentsStripe(env, autopay.livemode), account = { stripeAccount: autopay.stripe_account_id }
  const where = async (): Promise<Pick<RentRequestPage, 'status' | 'pay_url'>> => {
    if (payment?.captured_amount) return { status: 'paid', pay_url: null }
    if (payment && snapshot!.request_failed_at) return { status: 'failed', pay_url: openInvoiceUrl(await stripe.invoices.retrieve(snapshot!.invoice_id, {}, account)) }
    if (payment) return { status: dueOn > today ? 'scheduled' : 'processing', pay_url: null }
    if (autopay.activated_at) return { status: 'saved', pay_url: null }
    const session = await stripe.checkout.sessions.retrieve(sessionId, {}, account)
    return session.status === 'open' ? { status: 'open', pay_url: session.url } : { status: session.status === 'expired' ? 'expired' : covers.length ? dueOn > today ? 'scheduled' : 'processing' : 'saved', pay_url: null }
  }
  return { ...await where(), organization_name: booking.organization_name, home_name: booking.home_name, currency: stay.currency, due_on: dueOn,
    total_minor: total, move_in: moveIn,
    lines: displayMoveInLines(covers).map(({ label, amount_minor, note }) => ({ label, amount_minor: amount_minor ?? null, note })),
    rent: next ? { amount_minor: next.amount_minor - next.paid_minor, starts_on: next.due_on } : null }
}

async function rentPaymentMethod(stripe: Stripe, stripeAccount: string, session: Stripe.Checkout.Session) {
  if (session.mode !== 'setup' || session.status !== 'complete') throw new Error('Stripe returned an incomplete rent enrollment')
  const intentId = typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id
  if (!intentId) throw new Error('The rent enrollment has no SetupIntent')
  const intent = await stripe.setupIntents.retrieve(intentId, {}, { stripeAccount })
  const customer = typeof intent.customer === 'string' ? intent.customer : intent.customer?.id
  const paymentMethod = typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id
  const sessionCustomer = typeof session.customer === 'string' ? session.customer : session.customer?.id
  if (intent.status !== 'succeeded' || !customer || customer !== sessionCustomer || !paymentMethod) throw new Error('Stripe has not authorized this tenant payment method')
  return { sessionId: session.id, customer, paymentMethod, stripeAccount }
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
  const authorization = await rentPaymentMethod(stripe, stripeAccount, session)
  // The first activation also collects the money requested with it, less what was received toward the same things since; later months it pays toward are scheduled once it is paid.
  // Move-in costs wait for the day the stay starts, so until it has come a change to what is owed is charged as it then stands.
  // What was paid or is asked for by another request since takes its lines off this one, whichever request carried them.
  const now = new Date()
  const asked = enrollment.requested_covers ?? []
  const movesIn = coversDeposit(asked)
  const made = await queryFirst(db, authorizedRequestPaid, [organizationId, bookingId, session.id])
  const collects = !made && (!enrollment.activated_at || movesIn)
  const covered = new Set(asked.flatMap(entry => entry.kind === 'rent' ? [entry.period_start] : []))
  const sent = collects && asked.length ? requestSentQuery(bookingId, session.id) : null
  const since = sent ? (await queryAll<{ captured_amount: number; covers: string }>(db, `SELECT captured_amount, json_extract(price_snapshot_json,'$.request.covers') AS covers FROM payments
    WHERE organization_id=? AND subject_type='booking' AND subject_id=? AND json_type(price_snapshot_json,'$.request.covers')='array'
      AND json_extract(price_snapshot_json,'$.autopay_session_id') IS NOT ? AND created_at>coalesce((${sent.query}), json_extract('{}', 'MONEY_REQUEST_MESSAGE_MISSING'))`, [organizationId, bookingId, session.id, ...sent.params!]))
    .map(row => ({ open: row.captured_amount === 0, covers: JSON.parse(row.covers) as Covered })) : []
  const openSince = since.flatMap(row => row.open ? row.covers : [])
  const openRent = openSince.reduce((sum, line) => sum + (line.kind === 'rent' && covered.has(line.period_start) ? line.amount_minor ?? 0 : 0), 0)
  const stillOwed = stayDues(state.stay, state.money).reduce((sum, entry) => sum + (covered.has(entry.period_start) ? entry.owed_minor : 0), 0) - openRent
  const rest = asked.filter(entry => entry.kind !== 'rent')
  const askedRent = (enrollment.requested_minor ?? 0) - rest.reduce((sum, entry) => sum + (entry.amount_minor ?? 0), 0)
  const rentMinor = collects ? Math.max(0, askedRent - Math.max(0, (enrollment.requested_owed_minor ?? 0) - stillOwed)) : 0
  const deposit = collects && movesIn && !coversDeposit(openSince) ? await queryFirst<DepositNow>(db, depositNowQuery(bookingId).query, [bookingId]) : null
  if (collects && movesIn && !coversDeposit(openSince) && !deposit) throw new Error('The move-in request has no deposit terms')
  if (deposit && deposit.owed > depositPart({ request: { covers: asked } })) {
    throw new HTTPError({ statusCode: 409, message: 'The deposit increased after this request was sent. The tenant needs to approve a new request for the revised move-in costs.' })
  }
  // A request that took this one's place carries its one-time charges as the business last set them.
  const replacedSince = since.some(row => row.covers.some(line => line.kind === 'deposit' ? movesIn : line.kind === 'rent' && covered.has(line.period_start)))
  const settledFees = new Set(since.flatMap(row => row.covers.flatMap(line => line.kind === 'fee' ? [line.label] : [])))
  const fees = rest.filter(line => line.kind === 'fee' && !replacedSince && !settledFees.has(line.label))
  const deposits = rest.filter(line => line.kind === 'deposit')
  const collecting: Covered = !collects ? [] : [...rentLines(state.stay, rentMinor, now).covers, ...(deposit ? withDepositNow(deposits, deposit, state.stay.currency) : []), ...fees]
  const requestMinor = collecting.reduce((sum, entry) => sum + entry.amount_minor!, 0)
  // The invoice minimum applies to all move-in lines together.
  const charge = chargeableMinor(requestMinor, state.stay.currency) === requestMinor ? requestMinor : 0
  const requested = new Map(moneyWithRequest(state.stay, state.stay, charge ? rentMinor : 0).installments?.map(period => [period.period_start, period.paid_minor]))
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
  if (charge) await rentInvoice(db, env, { organizationId, bookingId, periodStart: null, request: { amountMinor: charge, covers: collecting, movesIn, read: { booking: state.booking, stay: state.stay } } },
    { ...authorization, maxMinor: enrollment.requested_minor!, expectedMinor: requestMinor, expectedDate: '' })
  // Nothing of the move-in costs is left for this charge to collect.
  else if (movesIn) await closeSuperseded(db, env, organizationId, await supersededRent(env, await authorizedRequestRows(db, organizationId, bookingId, session.id)))
  // The months being paid already wait for it: those the money requested with the authorization covers, and any the guest is paying through a link they had.
  const awaited = new Set<string | null>()
  for (const row of await queryAll<OpenRentRow>(db, `SELECT id, livemode, stripe_account_id, price_snapshot_json FROM payments WHERE organization_id=? AND subject_id=? AND ${openRentLink} ORDER BY created_at, id`, [organizationId, bookingId])) {
    const { autopay_session_id: authorized, request, installment } = JSON.parse(row.price_snapshot_json) as RentSnapshot
    if (authorized === session.id ? request : (await rentAtStripe(env, row)).settling) for (const month of request?.covers.filter(line => line.period_start) ?? [installment]) awaited.add(month.period_start)
  }
  for (const period of due.filter(period => !awaited.has(period.period_start) && (!changedPeriod || period.period_start === changedPeriod))) {
    await rentInvoice(db, env, { organizationId, bookingId, periodStart: period.period_start },
      { ...authorization, maxMinor: max, expectedMinor: period.amount_minor - period.paid_minor, expectedDate: period.due_on })
  }
  if (!enrollment.activated_at) {
    await writeRentSetting(db, { organizationId, bookingId, version: state.booking.version, key: 'autopay', expectedSession: session.id,
      value: { ...enrollment, activated_at: new Date().toISOString() } })
    // Stripe may have collected the request already: what it left of a later month is scheduled now that authorization stands.
    if (charge) await refreshRentAutopay(db, env, organizationId, bookingId, null)
  }
}

export async function stopRentAutopay(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, bookingId: string) {
  const booking = await rentBooking(db, organizationId, bookingId)
  const enrollment = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (!booking || !enrollment) return { autopay_enabled: false }
  if (!enrollment.stopping_at) await writeRentSetting(db, { organizationId, bookingId, version: booking.version,
    key: 'autopay', expectedSession: enrollment.session_id, value: { ...enrollment, stopping_at: new Date().toISOString() } })
  const stripe = paymentsStripe(env, enrollment.livemode)
  const account = { stripeAccount: enrollment.stripe_account_id }
  const session = await stripe.checkout.sessions.retrieve(enrollment.session_id, {}, account)
  if (session.status === 'open') await stripe.checkout.sessions.expire(session.id, {}, account)
  await voidStayRentInvoices(db, env, organizationId, bookingId, null, session.id)
  await writeRentSetting(db, { organizationId, bookingId, version: booking.version, key: 'autopay', expectedSession: session.id, value: null })
  return { autopay_enabled: false }
}

/** Withdraws an invitation the tenant has not answered, before the lease it was for changes. */
export async function withdrawRentInvitation(db: DbClient, env: Parameters<typeof paymentsStripe>[0], organizationId: string, bookingId: string, autopay: RentSettings['autopay']) {
  await pendingEnrollment(env, autopay)
  await stopRentAutopay(db, env, organizationId, bookingId)
}

export async function refreshRentAutopay(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, period: string | null) {
  const booking = await rentBooking(db, organizationId, bookingId)
  const enrollment = booking ? rentSettings(booking.rent_settings_json).autopay : undefined
  if (!enrollment?.activated_at || enrollment.stopping_at || (period && period < enrollment.period_start)) return
  const stripe = paymentsStripe(env, enrollment.livemode)
  const session = await stripe.checkout.sessions.retrieve(enrollment.session_id, {}, { stripeAccount: enrollment.stripe_account_id })
  await activateRentAutopay(db, stripe, env, organizationId, enrollment.stripe_account_id, session, period)
}
