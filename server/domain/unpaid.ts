import { executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { MAX_D1_BATCH_STATEMENTS } from '~/server/db/d1-limits'
import { AIRBNB_SUPPORT_CONVERSATION_SQL, conversationMemberSql } from '~/server/domain/conversations'
import { assertRoleAllows, BATCH_VIEWER, JOINED_VIEWER } from '~/server/utils/member-access'
import { depositReceivedSql } from '~/server/domain/deposits'
import { depositRefundedSql, paidLinesSql, rentPaidSql, rentRefundedSql } from '~/server/domain/payments/fee-treatment'
import { bookingDay, GUEST_ACCOUNT_READABLE_SQL } from '~/server/domain/requests'
import { guestEmailRefusal, type EmailDeliveryEnv } from '~/server/utils/email-delivery'
import type { StayLedgerPeriod, StayOnlinePayment, StayPayment } from '~/server/domain/stays'
import { isChannelManagedStay, type StayChannel } from '~/shared/bookings'
import { isCurrencyCode, stripeAmountStep, stripeMinimumCharge, type CurrencyCode } from '~/shared/currencies'
import { depositLabel } from '~/shared/deposits'
import type { ProductKind } from '~/shared/product-details'
import { contractualRentPeriods, enteredStayInstallments, rentDueOn, rentProjectionEnd, rentScheduleSchema, type RentSchedule, type StayInstallment } from '~/shared/stay-installments'
import type { RequestedCover } from '~/server/domain/rent-settings'
import type { UnpaidBooking, UnpaidReason } from '~/shared/unpaid'
import { platformText } from '~/shared/platform-locales'
import { formatCalendarDate, localDateAt, localDateTimeToInstant } from '~/utils/timezone'

/*
  Who owes the business money (#2079), defined on the booking: a month of a
  stay paid monthly that has started unpaid, a stay or a session paid by a
  deposit (#2179) that has begun with less paid than its total, and a deposit
  or retainer asked for and not received.
  A channel's reservation is paid through its channel and never owes here; a
  cancelled booking owes nothing. Everything is read from stored rows: the
  booking, the plan its checkout froze, Stripe payments, receipts recorded
  outside Stripe and deposit entries.
*/

/** What a stay's money is read from, as `stayMoneyColumns` selects it. */
export interface StayMoneyRow { offline_payments_json: string; online_payments_json: string; installments_json: string | null; rent_due_day?: number | null; rent_schedule_json?: string | null }

/** Money requested of the guest rather than one month's rent: its invoice names no month. */
const MONEY_REQUEST_SQL = "json_extract(price_snapshot_json, '$.rent_link') = 1 AND json_extract(price_snapshot_json, '$.installment.period_start') IS NULL"
/** The open invoice of a request for money. */
export const OPEN_REQUEST_INVOICE_SQL = `subject_type = 'booking' AND captured_amount = 0 AND ${MONEY_REQUEST_SQL}`
/**
 * Whether a stay has an open request for money, from stored rows: the guest has its invoice, a charge is scheduled on the payment
 * method they saved, or they have yet to save one or have it accepted. It stays open until it is paid or cancelled.
 * `booking` is the bookings row; `invoice` is whether it has the request's open invoice, for a read that has the stay's payments already.
 */
export const moneyRequestOpenSql = (booking: string, invoice = `EXISTS (SELECT 1 FROM payments WHERE organization_id = ${booking}.organization_id AND subject_id = ${booking}.id AND ${OPEN_REQUEST_INVOICE_SQL})`) =>
  `(${invoice} OR (json_extract(${booking}.rent_settings_json, '$.autopay.requested_minor') IS NOT NULL AND json_extract(${booking}.rent_settings_json, '$.autopay.activated_at') IS NULL))`
/** An open rent or request invoice is not a payment until something is captured on it. */
const COUNTED_PAYMENT_SQL = "(captured_amount > 0 OR json_extract(price_snapshot_json, '$.rent_link') IS NOT 1)"
/** What of each payment paid something other than the stay: its deposit and one-time charges, and the deposit sent back. `payments` is the table's name where this is read. */
const onlinePartsSql = (payments: string) => `'deposit_minor', ${paidLinesSql(payments, 'deposit')}, 'fee_minor', ${paidLinesSql(payments, 'fee')}, 'deposit_refunded_minor', ${depositRefundedSql(payments)}`
const onlinePaymentsSql = (payments: string) => `json_group_array(json_object(${onlinePartsSql(payments)}, 'covers', json(json_extract(price_snapshot_json, '$.request.covers')), 'payment_id', id, 'period_start', json_extract(price_snapshot_json, '$.installment.period_start'), 'currency', currency, 'amount_minor', amount, 'captured_minor', captured_amount,
      'requested', json(CASE WHEN ${MONEY_REQUEST_SQL} THEN 'true' ELSE 'false' END),
      'refunded_minor', refunded_amount, 'receipt_url', receipt_url, 'created_at', created_at))`
/** The same for a ledger alone: `rent_paid` and `rent_refunded` are what each payment paid toward the stay. */
export const onlineLedgerPaymentsSql = `json_group_array(json_object('period_start', period_start, 'requested', json(requested), 'captured_minor', rent_paid, 'refunded_minor', rent_refunded))`
const offlineLedgerFieldsSql = "'period_start', period_start, 'amount_minor', amount_minor"

const offlineMoneyColumns = (alias: string, when: string, ledgerOnly = false) => `
    CASE WHEN ${when} THEN (SELECT json_group_array(json_object(${ledgerOnly ? offlineLedgerFieldsSql : `'id', id, 'booking_id', booking_id, 'amount_minor', amount_minor, 'currency', currency,
      'method', method, 'paid_on', paid_on, 'reference', reference, 'note', note, 'period_start', period_start, 'created_at', created_at, 'created_by', created_by`}))
      FROM (SELECT ${ledgerOnly ? 'period_start, amount_minor' : '*'} FROM offline_payments WHERE organization_id = ${alias}.organization_id AND booking_id = ${alias}.id AND purpose = 'payment' ORDER BY paid_on, created_at)
    ) END AS offline_payments_json,
    json_extract(${alias}.rent_settings_json, '$.rent_due_day') AS rent_due_day,
    json_extract(${alias}.rent_settings_json, '$.rent_schedule') AS rent_schedule_json`

/**
 * A stay's receipts outside Stripe, its frozen monthly plan and its Stripe
 * payments, for a statement that names the booking `alias`; each is NULL
 * where `when` (SQL) does not hold.
 */
export const stayMoneyColumns = (alias: string, when = '1') => `${offlineMoneyColumns(alias, when)},
    CASE WHEN ${when} THEN (SELECT json_extract(price_snapshot_json, '$.installments') FROM payments WHERE organization_id = ${alias}.organization_id AND subject_type = 'booking' AND subject_id = ${alias}.id ORDER BY created_at, id LIMIT 1) END AS installments_json,
    CASE WHEN ${when} THEN (SELECT ${onlinePaymentsSql('paid')}
      FROM (SELECT * FROM payments WHERE organization_id = ${alias}.organization_id AND subject_type = 'booking' AND subject_id = ${alias}.id
        AND ${COUNTED_PAYMENT_SQL} ORDER BY created_at, id) paid
    ) END AS online_payments_json`

/** Totals by installment for the calendar's overdue indicator, refunds apart from receipts as stayMoney reads them. Receipt details belong to the reservation. */
export const stayCalendarMoneySql = (booking: string, online: string, when: string) => `CASE WHEN ${when} THEN json_object(
  'offline_payments_json', (SELECT json_group_array(json_object(${offlineLedgerFieldsSql})) FROM (
    SELECT period_start, SUM(amount_minor) AS amount_minor FROM offline_payments
    WHERE organization_id = ${booking}.organization_id AND booking_id = ${booking}.id AND purpose = 'payment' GROUP BY period_start, amount_minor < 0)),
  'online_payments_json', json(COALESCE(${online}.online_payments_json, '[]')),
  'installments_json', json(${online}.installments_json),
  'rent_due_day', ${booking}.rent_due_day,
  'rent_schedule_json', json(${booking}.rent_schedule_json),
  'deposit_received_minor', ${depositReceivedSql(`${booking}.organization_id`, `${booking}.id`)}
) END`

/** The facts of a stay its money is measured against. */
export interface LedgerStay { owner: 'app' | 'channel'; channel: StayChannel; check_in_date: string; check_out_date: string; total_minor: number; monthly_rate_minor: number | null; timezone: string }

export interface StayMoney {
  payments: StayPayment[]
  online_payments: StayOnlinePayment[]
  installments: StayLedgerPeriod[] | null
  /** Net paid within the lease schedule or, for other stays, toward the stay. */
  paid_minor: number
  /** What the host gave back of it: Stripe's refunds, and refunds recorded outside Stripe as negative payments. */
  refunded_minor: number
  ongoing_rent: boolean
  /** What the guest still owes. A refund the host sends is money given back, never a new balance. */
  balance_minor: number
  payment_status: 'unpaid' | 'partial' | 'paid' | 'overpaid' | null
  /** Under a rent schedule, the nights its billed months cover; none once a refund has cut into the rent of one, beyond what was paid above it. */
  billed_nights: { from: string; to: string } | null
}

/** A payment as the stay's ledger counts it, without the deposit and one-time charges it also paid; a refund that is not the deposit's returns those charges before rent. */
function towardStay(payment: StayOnlinePayment): StayOnlinePayment {
  const { deposit_minor: deposit = 0, fee_minor: fee = 0, deposit_refunded_minor: returned = 0 } = payment
  return { ...payment, captured_minor: payment.captured_minor - deposit - fee, refunded_minor: Math.max(0, payment.refunded_minor - returned - fee) }
}

export function stayMoney(stay: LedgerStay, row: StayMoneyRow, now = new Date()): StayMoney {
  const payments = JSON.parse(row.offline_payments_json) as StayPayment[]
  const onlinePayments = JSON.parse(row.online_payments_json) as StayOnlinePayment[]
  const online = onlinePayments.map(towardStay)
  const schedule = row.rent_schedule_json && !row.installments_json ? rentScheduleSchema.parse(JSON.parse(row.rent_schedule_json)) : null
  const today = localDateAt(now, stay.timezone)
  const ledger = stayLedger(stay, row.installments_json, online, payments, row.rent_due_day, schedule, today)
  const installments = ledger?.periods ?? null
  const ongoing_rent = schedule?.last_due_on === null
  // Receipts for earlier contractual periods remain in the history, outside the new schedule's totals.
  const scheduledStarts = schedule ? new Set(installments?.map(period => period.period_start)) : null
  const countsTowardRent = ({ period_start: start }: { period_start: string | null }) => start === null || !scheduledStarts || scheduledStarts.has(start)
  // A refund first returns what was paid above what was due; only the rest is the host giving money back, and that never
  // reopens what was paid. A stay paid past its total (shortened, not yet refunded) is overpaid.
  const received = payments.filter(countsTowardRent).reduce((sum, payment) => sum + Math.max(payment.amount_minor, 0), 0)
    + online.filter(countsTowardRent).reduce((sum, payment) => sum + payment.captured_minor, 0)
  const refunded = online.filter(countsTowardRent).reduce((sum, payment) => sum + payment.refunded_minor, 0)
    - payments.filter(countsTowardRent).reduce((sum, payment) => sum + Math.min(payment.amount_minor, 0), 0)
  const paid = received - refunded
  const returnedExcess = ledger ? ledger.returned_excess_minor : Math.min(refunded, Math.max(0, received - stay.total_minor))
  const balance_minor = schedule && installments
    ? installments.filter(period => !ongoing_rent || period.due_on <= today).reduce((sum, period) => sum + Math.max(period.amount_minor - period.paid_minor, 0), 0)
    : Math.max(stay.total_minor - received + returnedExcess, 0)
  const status = isChannelManagedStay(stay) ? null
    : balance_minor > 0 ? received === 0 ? 'unpaid' : 'partial'
      : !ongoing_rent && paid > stay.total_minor ? 'overpaid' : 'paid'
  return { payments, online_payments: onlinePayments, installments, paid_minor: paid, refunded_minor: refunded, ongoing_rent, balance_minor, payment_status: status,
    billed_nights: schedule && installments?.length && refunded <= returnedExcess ? { from: installments[0]!.period_start, to: installments.at(-1)!.period_end } : null }
}

/**
 * Each month of a stay paid monthly against what was paid toward it: its
 * checkout payment pays the first, each Stripe invoice its own, and a receipt
 * recorded outside Stripe the month it names. A month is overdue once its
 * first day has passed in the home's clock without being paid.
 */
function stayLedger(stay: LedgerStay, plan: string | null, online: StayOnlinePayment[], offline: StayPayment[], dueDay: number | null | undefined, schedule: RentSchedule | null, today: string): { periods: StayLedgerPeriod[]; returned_excess_minor: number } | null {
  const projection = schedule?.stopped_on ?? today
  const scheduled = schedule && stay.monthly_rate_minor && dueDay
    ? contractualRentPeriods({ ...stay, monthly_rate_minor: stay.monthly_rate_minor }, dueDay, { ...schedule, stopped_on: undefined },
      rentProjectionEnd(projection < schedule.first_due_on ? schedule.first_due_on : projection))?.flatMap(period => {
      if (!schedule.stopped_on || period.due_on <= schedule.stopped_on) return [period]
      // Rent collected in advance stays attached to its installment after the remaining future balance is cancelled.
      const prepaid = online.filter(payment => payment.period_start === period.period_start)
        .reduce((sum, payment) => sum + payment.captured_minor, 0)
        + offline.filter(payment => payment.period_start === period.period_start).reduce((sum, payment) => sum + Math.max(payment.amount_minor, 0), 0)
      return prepaid > 0 ? [{ ...period, amount_minor: Math.min(prepaid, period.amount_minor) }] : []
    }) : null
  if (schedule && !scheduled) throw new Error('The signed rent schedule does not match its reservation')
  const periods = scheduled ?? (plan ? JSON.parse(plan) as StayInstallment[] : enteredStayInstallments(stay, paidAtCheckout(online)))
  if (!periods) return null
  // A payment naming no month is the checkout's, which paid the first. A month is paid by what the guest paid toward it:
  // a refund first returns what it was paid above its rent, and the rest the host gives back never makes it owed again.
  const monthOf = (payment: StayOnlinePayment) => payment.period_start ?? periods[0]!.period_start
  const starts = new Set(periods.map(period => period.period_start))
  const toward = (period: { period_start: string }) => ({
    online: online.filter(payment => !payment.requested && monthOf(payment) === period.period_start),
    offline: offline.filter(payment => payment.period_start === period.period_start),
  })
  const named = periods.map(period => toward(period).online.reduce((sum, payment) => sum + payment.captured_minor, 0)
    + toward(period).offline.reduce((sum, payment) => sum + Math.max(payment.amount_minor, 0), 0))
  const returned = periods.map((period, index) => Math.min(Math.max(0, named[index]! - period.amount_minor),
    toward(period).online.reduce((sum, payment) => sum + payment.refunded_minor, 0) - toward(period).offline.reduce((sum, payment) => sum + Math.min(payment.amount_minor, 0), 0)))
  // Only receipts without an assigned period can carry forward under a signed schedule; a refund naming no month comes out of them first.
  const loose = offline.filter(payment => payment.period_start === null || (!schedule && !starts.has(payment.period_start)))
  // Money requested for no one month is received as such a receipt is: the oldest unpaid month first, then the next.
  const requested = online.filter(payment => payment.requested)
  const carried = loose.reduce((sum, payment) => sum + Math.max(payment.amount_minor, 0), 0) + requested.reduce((sum, payment) => sum + payment.captured_minor, 0)
    + (plan || schedule ? 0 : named.reduce((sum, paid, index) => sum + Math.max(0, paid - periods[index]!.amount_minor - returned[index]!), 0))
  const returnedLoose = Math.min(carried, -loose.reduce((sum, payment) => sum + Math.min(payment.amount_minor, 0), 0))
  let unassigned = carried - returnedLoose
  const ledger = periods.map((period, index) => {
    const assigned = plan ? named[index]! : Math.min(named[index]!, period.amount_minor)
    const applied = Math.max(0, Math.min(unassigned, period.amount_minor - assigned))
    unassigned -= applied
    const paid = assigned + applied
    const dueOn = scheduled?.[index]?.due_on ?? (!plan && dueDay ? rentDueOn(period.period_start, dueDay) : period.period_start)
    const status = paid >= period.amount_minor ? 'paid' : paid > 0 ? 'partial' : dueOn < today ? 'overdue' : dueOn === today ? 'due' : 'upcoming'
    return { ...period, paid_minor: paid, due_on: dueOn, proposed_paid_minor: applied, status }
  })
  // Of a requested payment the host sent back, only what no month took was above what was due.
  const returnedRequested = Math.min(unassigned, requested.reduce((sum, payment) => sum + payment.refunded_minor, 0))
  return { returned_excess_minor: returned.reduce((sum, amount) => sum + amount, 0) + returnedLoose + returnedRequested, periods: ledger as StayLedgerPeriod[] }
}

/** Whether the stay was paid through its own checkout: that payment names no month, and no request made it. */
export const paidAtCheckout = (online: readonly Pick<StayOnlinePayment, 'period_start' | 'requested'>[]) => online.some(payment => payment.period_start === null && !payment.requested)

/** One thing a booking still has to pay, and from when. */
export interface Due {
  /** Names it within its booking: `rent:<period_start>`, `balance` or `deposit`. */
  key: string
  reason: UnpaidReason
  /** What it is for: "Rent for Dec 1 – Jan 1", "Balance", the deposit's own label. */
  label: string
  period_start: string | null
  period_end: string | null
  owed_minor: number
  /** When it falls due: the month's or stay's first day in the home's clock, or when the booking was made for a deposit. */
  due_at: string
  /** The local day it fell due. */
  due_on: string
  /** Owed now: a month whose first day has passed, a stay that has begun, a deposit once the booking stands. */
  owed: boolean
}

/** A booking as what it owes is read: the booking row, its deposit, and for a stay its money. */
export interface DueBooking {
  id: string
  status: 'pending' | 'confirmed' | 'cancelled'
  owner: 'app' | 'channel'
  channel: StayChannel
  unit: 'nights' | 'slot'
  product_kind: ProductKind
  timezone: string
  starts_at: string
  ends_at: string
  created_at: string
  total_minor: number | null
  monthly_rate_minor: number | null
  deposit_minor: number | null
  deposit_received_minor: number
}

const dayStart = (day: string, timezone: string) => localDateTimeToInstant(day, '00:00', timezone, 'compatible').toISOString()
const shortDay = (day: string) => formatCalendarDate(day, 'en', { month: 'short', day: 'numeric' })
export const rentLabel = (start: string, end: string) => `Rent for ${shortDay(start)} – ${shortDay(end)}`

/** What a stay or a session paid by a deposit still has to pay: each unpaid month of a stay paid monthly, or the rest of its total from its first day. Nothing for a channel's, a request or a cancelled booking. */
export function stayDues(stay: LedgerStay & { status: DueBooking['status'] }, money: Pick<StayMoney, 'installments' | 'paid_minor' | 'balance_minor' | 'ongoing_rent'>, now = new Date()): Due[] {
  if (stay.status !== 'confirmed' || isChannelManagedStay(stay)) return []
  const today = localDateAt(now, stay.timezone)
  const balance = (owed: number): Due[] => owed > 0 ? [{ key: 'balance', reason: 'balance', label: 'Balance', period_start: null, period_end: null, owed_minor: owed,
    due_at: dayStart(stay.check_in_date, stay.timezone), due_on: stay.check_in_date, owed: stay.check_in_date <= today }] : []
  if (money.installments) {
    const months: Due[] = money.installments.filter(period => period.paid_minor < period.amount_minor).map(period => ({
      key: `rent:${period.period_start}`, reason: 'rent', label: rentLabel(period.period_start, period.period_end),
      period_start: period.period_start, period_end: period.period_end, owed_minor: period.amount_minor - period.paid_minor,
      due_at: dayStart(period.due_on, stay.timezone), due_on: period.due_on, owed: period.due_on < today,
    }))
    // A total raised past the plan the checkout froze (a longer stay agreed later) owes the difference as the stay's balance;
    // one lowered below it owes no more than the new total leaves, the latest months first forgiven.
    if (money.ongoing_rent) return months
    const planned = money.installments.reduce((sum, period) => sum + period.amount_minor, 0)
    let left = money.balance_minor
    const capped = months.flatMap((due) => {
      const owed = Math.min(due.owed_minor, left)
      left -= owed
      return owed > 0 ? [{ ...due, owed_minor: owed }] : []
    })
    return [...capped, ...balance(Math.min(stay.total_minor - planned, left))]
  }
  return balance(money.balance_minor)
}

/** The deposit or retainer still to be received. Required minus received: a deposit returned at checkout was paid, not owed again. */
export function depositDue(booking: DueBooking): Due | null {
  if (booking.status !== 'confirmed' || isChannelManagedStay(booking) || !booking.deposit_minor || booking.deposit_received_minor >= booking.deposit_minor) return null
  return { key: 'deposit', reason: 'deposit', label: depositLabel(booking.product_kind), period_start: null, period_end: null,
    owed_minor: booking.deposit_minor - booking.deposit_received_minor, due_at: booking.created_at, due_on: localDateAt(new Date(booking.created_at), booking.timezone), owed: true }
}

/** Every unpaid thing of one booking, oldest first. */
export function bookingDues(booking: DueBooking, money: StayMoneyRow | StayMoney | null, now = new Date()): Due[] {
  const deposit = depositDue(booking)
  const ledger = booking.total_minor !== null && money ? ledgerStay(booking) : null
  const stay = ledger && money ? stayDues(ledger, 'installments' in money ? money : stayMoney(ledger, money, now), now) : []
  return [...stay, ...(deposit ? [deposit] : [])].sort((left, right) => left.due_at.localeCompare(right.due_at) || left.key.localeCompare(right.key))
}

export function ledgerStay(booking: Pick<DueBooking, 'id' | 'owner' | 'channel' | 'status' | 'total_minor' | 'monthly_rate_minor' | 'timezone' | 'starts_at' | 'ends_at'>): LedgerStay & { status: DueBooking['status'] } {
  if (booking.total_minor === null) throw new Error(`Booking ${booking.id} has no total`)
  return { owner: booking.owner, channel: booking.channel, status: booking.status, total_minor: booking.total_minor, monthly_rate_minor: booking.monthly_rate_minor, timezone: booking.timezone,
    check_in_date: bookingDay(booking.starts_at, booking.timezone), check_out_date: bookingDay(booking.ends_at, booking.timezone) }
}

// ---------------------------------------------------------------------------
// Today: one stored task per thing to pay, written by the operation that makes
// the debt and closed by the one that pays it, in the same batch. A month's
// task is due on its first day, so Today shows it then with no timer.
// ---------------------------------------------------------------------------

export const PAYMENT_TASK_KIND = 'payment_due'
const DEPOSIT_KEY = 'deposit'

/**
 * A stay's month and balance tasks as one write leaves the stay: open for each
 * thing still to pay, done for one that was paid, cancelled for a month its
 * dates no longer have. `money` is the stay's money after the write; `guard`
 * keeps every statement to a batch whose write took effect.
 */
export function stayPaymentTaskQueries(input: {
  organizationId: string; stay: LedgerStay & { id: string; product_id: string; status: DueBooking['status'] }
  money: Pick<StayMoney, 'installments' | 'paid_minor' | 'balance_minor' | 'ongoing_rent'>; now: string; guard?: BatchQuery
}): BatchQuery[] {
  const { organizationId, stay, now } = input
  const rows = JSON.stringify(stayDues(stay, input.money, new Date(now)).map(due => ({ id: crypto.randomUUID(), key: due.key, due_at: due.due_at })))
  // What the stay is paid in now: its months, or its total at once. A task for anything else was for dates it no longer has,
  // and every task of a stay cancelled or paid through its channel is cancelled.
  const standing = stay.status === 'confirmed' && !isChannelManagedStay(stay)
  const known = JSON.stringify(!standing ? [] : [...input.money.installments?.map(period => `rent:${period.period_start}`) ?? [], 'balance'])
  const guard = input.guard ? ` AND (${input.guard.query})` : ''
  const guardParams = input.guard?.params ?? []
  const prefix = `payment:${stay.id}:`
  return [{
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, timezone, due_at, status, dedupe_key, version, created_at, updated_at)
      SELECT json_extract(value, '$.id'), ?, '${PAYMENT_TASK_KIND}', 'booking', ?, ?, ?, json_extract(value, '$.due_at'), 'open', ? || json_extract(value, '$.key'), 1, ?, ?
        FROM json_each(?) WHERE 1 = 1${guard}
      ON CONFLICT (dedupe_key) DO UPDATE SET status = 'open', closed_at = NULL, closed_by_user_id = NULL, due_at = excluded.due_at, timezone = excluded.timezone, version = tasks.version + 1, updated_at = excluded.updated_at
        WHERE tasks.status <> 'open' OR tasks.due_at IS NOT excluded.due_at`,
    params: [organizationId, stay.id, stay.product_id, stay.timezone, prefix, now, now, rows, ...guardParams],
  }, {
    query: `UPDATE tasks SET status = CASE WHEN substr(dedupe_key, ?) IN (SELECT value FROM json_each(?)) THEN 'done' ELSE 'cancelled' END,
        closed_at = ?, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND kind = '${PAYMENT_TASK_KIND}' AND subject_type = 'booking' AND subject_id = ? AND status = 'open'
        AND dedupe_key <> ? AND substr(dedupe_key, ?) NOT IN (SELECT json_extract(value, '$.key') FROM json_each(?))${guard}`,
    params: [prefix.length + 1, known, now, now, organizationId, stay.id, prefix + DEPOSIT_KEY, prefix.length + 1, rows, ...guardParams],
  }]
}

/**
 * The batch stops unless the stay's receipts are exactly the ones its tasks
 * were computed from, compared by what the ledger reads of each (the month it
 * names and its amount): a receipt written at the same time is reloaded, not lost.
 */
export function receiptsAre(organizationId: string, stayId: string, receipts: readonly Pick<StayPayment, 'amount_minor' | 'period_start'>[]): BatchQuery {
  const keys = receipts.map(receipt => `${receipt.period_start ?? '-'}:${receipt.amount_minor}`).sort()
  return {
    query: `SELECT CASE WHEN (SELECT group_concat(k, '|') FROM (SELECT COALESCE(period_start, '-') || ':' || amount_minor AS k FROM offline_payments
        WHERE organization_id = ? AND booking_id = ? AND purpose = 'payment' ORDER BY k)) IS ? THEN 1 ELSE json_extract('{}', '${RECEIPTS_CHANGED}') END`,
    params: [organizationId, stayId, keys.length ? keys.join('|') : null],
  }
}
const RECEIPTS_CHANGED = 'RECEIPTS_CHANGED'
export const receiptsChanged = (error: unknown) => error instanceof Error && error.message.includes(RECEIPTS_CHANGED)

/** A stay's money as a write that changes it reads it first. */
export type StayMoneyFacts = LedgerStay & StayMoneyRow & { id: string; product_id: string; status: DueBooking['status']; currency: string }

/** One booking's money by its id: a stay, or a session paid by a deposit; null for a booking with no total. */
export function stayMoneyQuery(organization: BatchQuery, bookingId: string): BatchQuery {
  return {
    query: `SELECT b.id, b.product_id, b.status, b.owner, b.channel, b.timezone, b.starts_at, b.ends_at, b.total_minor, b.monthly_rate_minor, b.currency, ${stayMoneyColumns('b')}
      FROM bookings b WHERE b.organization_id = ${organization.query} AND b.id = ? AND b.total_minor IS NOT NULL`,
    params: [...organization.params ?? [], bookingId],
  }
}

export function stayMoneyFactsFrom(result: unknown): StayMoneyFacts | null {
  const row = result as (Omit<StayMoneyFacts, 'check_in_date' | 'check_out_date'> & { starts_at: string; ends_at: string }) | undefined
  if (!row) return null
  const { starts_at: startsAt, ends_at: endsAt, ...facts } = row
  return { ...facts, check_in_date: bookingDay(startsAt, row.timezone), check_out_date: bookingDay(endsAt, row.timezone) }
}

export async function readStayMoney(db: DbClient, organizationId: string, bookingId: string): Promise<StayMoneyFacts | null> {
  const [rows] = await executeBatch(db, [stayMoneyQuery({ query: '?', params: [organizationId] }, bookingId)], { operation: 'Read stay money' })
  return stayMoneyFactsFrom(rows!.results[0])
}

/**
 * A session paid by a deposit (#2179) as the team reads it: its whole price,
 * what was paid online and recorded at the session, what is left, and each
 * receipt recorded outside Stripe.
 */
export function sessionBalance(booking: LedgerStay & StayMoneyRow & { currency: string }) {
  const money = stayMoney(booking, booking)
  return {
    total_minor: booking.total_minor, currency: booking.currency, paid_minor: money.paid_minor, refunded_minor: money.refunded_minor, owed_minor: money.balance_minor, payment_status: money.payment_status,
    payments: money.payments.map(({ id, amount_minor, method, paid_on, reference }) => ({ id, amount_minor, method, paid_on, reference })),
  }
}

/** `stayPaymentTaskQueries` for a stay as `readStayMoney` read it, changed by the caller to what its write leaves. */
export function stayMoneyTaskQueries(organizationId: string, stay: StayMoneyFacts, now: string, guard?: BatchQuery): BatchQuery[] {
  return stayPaymentTaskQueries({ organizationId, stay, money: stayMoney(stay, stay, new Date(now)), now, guard })
}

export function refundedStayTaskQueries(organizationId: string, stay: StayMoneyFacts, paymentId: string, refundedMinor: number, depositRefundedMinor: number, now: string): BatchQuery[] {
  const previous = JSON.parse(stay.online_payments_json) as Array<{ payment_id: string; refunded_minor: number }>
  const online = previous.map(entry => entry.payment_id === paymentId
    ? { ...entry, refunded_minor: refundedMinor, deposit_refunded_minor: depositRefundedMinor } : entry)
  // Refuse a task projection if a receipt changed between its read and write.
  return [
    receiptsAre(organizationId, stay.id, JSON.parse(stay.offline_payments_json)),
    ...stayMoneyTaskQueries(organizationId, { ...stay, online_payments_json: JSON.stringify(online) }, now),
  ]
}

/**
 * Every open payment task of a booking that no longer owes the business
 * anything, because it was cancelled or its channel now collects, closed in
 * the batch of the write that did it. Reads the booking as that write left it.
 */
export function closedBookingPaymentTasksQuery(organizationId: string, bookingId: string, now: string): BatchQuery {
  return {
    query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND kind = '${PAYMENT_TASK_KIND}' AND subject_type = 'booking' AND subject_id = ? AND status = 'open'
        AND EXISTS (SELECT 1 FROM bookings b WHERE b.organization_id = tasks.organization_id AND b.id = tasks.subject_id
          AND (b.status = 'cancelled' OR b.owner <> 'app' OR b.channel <> 'direct'))`,
    params: [now, now, organizationId, bookingId],
  }
}

/**
 * A booking's deposit task from its stored deposit, in SQL: it needs nothing
 * the write's caller holds, so any write that changes the deposit or makes
 * the booking appends it. Open while less was received than is asked for.
 */
export function depositTaskQuery(organizationId: string, booking: { sql: string; params?: unknown[] }, now: string, guard?: BatchQuery): BatchQuery {
  const owed = `b.status = 'confirmed' AND b.owner = 'app' AND b.channel = 'direct' AND COALESCE(b.deposit_minor, 0) > ${depositReceivedSql('b.organization_id', 'b.id')}`
  return {
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, timezone, due_at, status, closed_at, dedupe_key, version, created_at, updated_at)
      SELECT ?, b.organization_id, '${PAYMENT_TASK_KIND}', 'booking', b.id, b.product_id, b.timezone, b.created_at,
          CASE WHEN ${owed} THEN 'open' WHEN b.status = 'cancelled' THEN 'cancelled' ELSE 'done' END, CASE WHEN ${owed} THEN NULL ELSE ? END, 'payment:' || b.id || ':${DEPOSIT_KEY}', 1, ?, ?
        FROM bookings b
       WHERE b.organization_id = ? AND b.id = ${booking.sql}${guard ? ` AND (${guard.query})` : ''}
         AND (${owed} OR EXISTS (SELECT 1 FROM tasks t WHERE t.dedupe_key = 'payment:' || b.id || ':${DEPOSIT_KEY}'))
      ON CONFLICT (dedupe_key) DO UPDATE SET status = excluded.status, closed_at = excluded.closed_at, closed_by_user_id = NULL, version = tasks.version + 1, updated_at = excluded.updated_at
        WHERE tasks.status IS NOT excluded.status`,
    params: [crypto.randomUUID(), now, now, now, organizationId, ...booking.params ?? [], ...guard?.params ?? []],
  }
}

// ---------------------------------------------------------------------------
// The read: every booking that owes, for the Unpaid list, MCP and iOS.
// ---------------------------------------------------------------------------

/** How the message that requests money is keyed in its conversation. */
export const MONEY_REQUEST_MESSAGE = 'money-request:'

/**
 * Every booking's Stripe payments in one pass over the organization's, for a
 * read of many bookings: payments has no index by booking, so a subquery per
 * booking reads them all each time.
 */
const bookingPaymentsSql = (organization: string, bookings: string | undefined, ledgerOnly: boolean) => `(SELECT subject_id, MAX(installments_json) AS installments_json, ${ledgerOnly ? onlineLedgerPaymentsSql : onlinePaymentsSql('paid')} FILTER (WHERE ${COUNTED_PAYMENT_SQL}) AS online_payments_json,
        MAX(CASE WHEN request_open THEN amount END) AS money_request_open_minor, MAX(CASE WHEN request_open THEN json_extract(price_snapshot_json, '$.request.key') END) AS money_request_key,
        MAX(CASE WHEN request_open THEN json_object('covers', json_extract(price_snapshot_json, '$.request.covers'), 'failed_at', json_extract(price_snapshot_json, '$.request_failed_at'), 'authorized', json_extract(price_snapshot_json, '$.autopay_session_id') IS NOT NULL) END) AS money_request_state_json
      FROM (SELECT *, ${OPEN_REQUEST_INVOICE_SQL} AS request_open,
          ${ledgerOnly ? `json_extract(price_snapshot_json, '$.installment.period_start') AS period_start, CASE WHEN ${MONEY_REQUEST_SQL} THEN 'true' ELSE 'false' END AS requested, ${rentPaidSql('payments')} AS rent_paid, ${rentRefundedSql('payments')} AS rent_refunded,` : ''}
          CASE WHEN row_number() OVER (PARTITION BY subject_id ORDER BY created_at, id) = 1 THEN json_extract(price_snapshot_json, '$.installments') END AS installments_json
        FROM payments WHERE organization_id = ${organization} AND subject_type = 'booking' ${bookings ? `AND subject_id IN (${bookings})` : ''} ORDER BY subject_id, created_at, id) paid
      GROUP BY subject_id)`

/** A booking's rent and request invoices the guest or Stripe can still pay, as stored: one a change could not close at Stripe is cancelled from the stay's payments. */
export const openInvoicesQuery = (organization: string, bookingId: string): BatchQuery => ({
  query: `SELECT id, amount, currency, json_extract(price_snapshot_json, '$.installment.period_start') AS period_start, ${MONEY_REQUEST_SQL} AS requested FROM payments
    WHERE organization_id = ${organization} AND subject_type = 'booking' AND subject_id = ? AND captured_amount = 0 AND json_extract(price_snapshot_json, '$.rent_link') = 1 ORDER BY created_at, id`, params: [bookingId] })
export interface OpenInvoice { id: string; amount: number; currency: CurrencyCode; period_start: string | null; requested: number }

/** One unpaid-candidate booking as `unpaidQuery` reads it. */
export type UnpaidRow = DueBooking & StayMoneyRow & {
  deposit_nonrefundable_minor: number | null
  product_id: string; product_name: string; location_id: string | null; location_title: string | null
  currency: string | null; guest_name: string | null; guest_image_url: string | null; conversation_id: string | null
  guest_email: string | null; guest_account_readable: number | null
  rent_settings_json: string | null; money_request_sent_at: string | null; money_request_note: string | null
  /** `moneyRequestOpenSql`, and the amount of its invoice once it has one. */
  money_request_open: number; money_request_open_minor: number | null
  /** The open request's lines, when its payment last failed, and whether it is charged on a payment method the guest saved. */
  money_request_state_json: string | null
}

export type TodayUnpaidRow = UnpaidRow & { viewer_seated: number }

/**
 * The bookings that may owe, as one statement for the caller's batch: every
 * standing booking the business took itself with a deposit asked for, or a
 * stay with a total. `organization` is SQL naming the organization (NULL reads
 * nothing); `bookings` reads a set of booking ids instead, whether or not they
 * have anything to pay. Today supplies its management scope and reads its
 * card's conversation access from the joined viewer row: whoever manages the
 * business reads every booking, so that is not asked again per row.
 */
export function unpaidQuery(organization: { sql: string; params?: unknown[] }, bookings?: { sql: string; params?: unknown[] }, viewer?: { user: string } | 'today'): BatchQuery {
  const readableConversation = viewer && viewer !== 'today'
    ? `CASE WHEN ${conversationMemberSql('r', viewer.user, 'booking')} AND NOT ${AIRBNB_SUPPORT_CONVERSATION_SQL('r')} THEN r.id END` : 'r.id'
  const today = viewer === 'today'
  return {
    query: `SELECT b.id, b.status, b.owner, b.channel, CASE WHEN b.product_session_id IS NULL THEN 'nights' ELSE 'slot' END AS unit, b.product_id, p.kind AS product_kind,
        COALESCE(sc.internal_name, p.name) AS product_name, COALESCE(b.location_id, sc.location_id) AS location_id, l.title AS location_title,
        b.starts_at, b.ends_at, b.timezone, b.created_at, b.total_minor, b.monthly_rate_minor, COALESCE(b.currency, org.default_currency) AS currency, b.deposit_minor, b.deposit_nonrefundable_minor,
        ${depositReceivedSql('b.organization_id', 'b.id')} AS deposit_received_minor,
        json_extract(r.payload_json, '$.guest.name') AS guest_name, (SELECT u.image FROM user u WHERE u.id = ${today ? 'r.user_id' : 'b.user_id'}) AS guest_image_url, ${readableConversation} AS conversation_id, b.rent_settings_json,
        ${today ? `${conversationMemberSql('r', JOINED_VIEWER.user, 'booking')} AS viewer_seated,` : ''}
        NULLIF(TRIM(json_extract(r.payload_json, '$.guest.email')), '') AS guest_email, (SELECT ${GUEST_ACCOUNT_READABLE_SQL} FROM user WHERE id = r.user_id) AS guest_account_readable,
        m.created_at AS money_request_sent_at, json_extract(m.payload_json, '$.request_note') AS money_request_note, ${moneyRequestOpenSql('b', 'pay.money_request_open_minor IS NOT NULL')} AS money_request_open, pay.money_request_open_minor, pay.money_request_state_json,
        pay.installments_json, COALESCE(pay.online_payments_json, '[]') AS online_payments_json, ${offlineMoneyColumns('b', '1', today)}
      FROM ${today ? JOINED_VIEWER.join : ''}bookings b
      JOIN organization org ON org.id = b.organization_id
      JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
      LEFT JOIN product_stay_configs sc ON b.product_session_id IS NULL AND sc.organization_id = b.organization_id AND sc.product_id = b.product_id
      LEFT JOIN business_locations l ON l.organization_id = b.organization_id AND l.id = COALESCE(b.location_id, sc.location_id)
      LEFT JOIN conversations r ON r.organization_id = b.organization_id AND r.booking_id = b.id AND r.kind = 'booking'
      LEFT JOIN ${bookingPaymentsSql(today ? BATCH_VIEWER.organization : organization.sql, bookings?.sql, today)} pay ON pay.subject_id = b.id
      -- The message that requested the money, unless its delivery failed.
      LEFT JOIN messages m ON m.dedupe_key = 'guest-thread-operation:' || r.id || ':${MONEY_REQUEST_MESSAGE}' || COALESCE(pay.money_request_key, json_extract(b.rent_settings_json, '$.autopay.requested_key'))
        AND NOT EXISTS (SELECT 1 FROM guest_thread_deliveries d WHERE d.message_id = m.id AND d.status NOT IN ('accepted', 'sent', 'delivered', 'read'))
     WHERE b.organization_id = ${organization.sql} AND b.status = 'confirmed' AND b.owner = 'app' AND b.channel = 'direct'
       AND ${bookings ? `b.id IN (${bookings.sql})` : '(COALESCE(b.deposit_minor, 0) > 0 OR b.total_minor > 0)'}
     ORDER BY b.starts_at, b.id`,
    params: [organization, bookings, organization, bookings].flatMap(part => part?.params ?? []),
  }
}

/** What the guest of a stay the business entered can be asked to pay through Stripe. */
export interface RequestableMoney {
  /** The deposit still to be received, and the day it can be paid: what it and a request with it are due on. Null where none is owed or the guest cannot be asked for it yet. */
  deposit: { label: string; owed_minor: number; due_on: string } | null
  /** The rent or balance due to date, oldest first, or before anything is due the next to fall due; and its sum: what a request asks for unless the host changes it. Empty when only the deposit is owed. */
  due: Due[]
  due_minor: number
  /** Everything still owed that Stripe does not already charge on the authorized payment method, due or not: the most a request may ask for. */
  owed_minor: number
  /** Stripe's minimum charge amount. Less than this owed cannot be requested. */
  minimum_minor: number
  /** Stripe accepts only multiples of this. */
  step_minor: number
  /** Amounts that would leave a month owing less than Stripe's minimum, and the nearest that do not: `below` is null when it is itself too little. */
  gaps: { from: number; to: number; below: number | null; above: number }[]
  currency: CurrencyCode
  /** Later months remain at a monthly rate, Stripe does not collect them yet, and the guest has the email authorizing them needs. */
  autopay: boolean
}

type RequestSettings = { autopay?: { activated_at?: string; failure?: string; period_start: string; requested_minor?: number; requested_covers?: RequestedCover[] }; rent_schedule?: { stopped_on?: string } }

/** When Stripe charges an authorized payment method for a month: 9:00 on its due date, in the home's clock. */
export const rentChargedAt = (dueOn: string, timezone: string) => localDateTimeToInstant(dueOn, '09:00', timezone, 'compatible').getTime()

/**
 * Why money cannot be requested: the booking is not a confirmed stay the business entered (`stay`), it is paid through its own checkout, nothing is
 * left to pay, a request is already open (`requested`), Stripe already charges the rest, payments are not set up, the guest has nowhere to receive the request, or the deposit alone is owed and
 * can be paid only once the stay starts (`start`).
 */
export type MoneyRequestRefusal = 'stay' | 'requested' | 'checkout' | 'paid' | 'autopay' | 'payments' | 'guest_email' | 'start'

/** The day move-in costs are due and can first be paid: the day the stay starts, or today once it has. */
export const moveInDueOn = (start: string, today: string) => start > today ? start : today

/** What a refusal says to the host. */
export const moneyRequestRefusalText = (refusal: MoneyRequestRefusal, locale: string) => platformText(locale, `cms.request_money_refused_${refusal}`)

/**
 * The one rule for requesting money, read by Today, the reservation and the
 * send: a stay the business entered can be asked for what it still owes at any
 * time, due or not, once payments are on and its guest can receive the request.
 * `unpaid` is the booking's dues at `now`, for a caller that has them.
 */
export function moneyRequest(row: UnpaidRow | null | undefined, payments: boolean, env: EmailDeliveryEnv, now = new Date(), unpaid?: Due[]): { ask: RequestableMoney; refusal: null } | { ask: null; refusal: MoneyRequestRefusal } {
  if (!row) return { ask: null, refusal: 'stay' }
  if (row.money_request_open) return { ask: null, refusal: 'requested' }
  const ask = requestableMoney(row, now, unpaid ?? bookingDues(row, row, now))
  if (typeof ask === 'string') return { ask: null, refusal: ask }
  if (!payments) return { ask: null, refusal: 'payments' }
  // A guest with no email reads the request in their own Blawby account. Authorizing later rent needs an email, so they are asked for the money alone.
  if (!row.guest_email) return row.guest_account_readable ? { ask, refusal: null } : { ask: null, refusal: 'guest_email' }
  return guestEmailRefusal(env, row.guest_email) ? { ask: null, refusal: 'guest_email' } : { ask, refusal: null }
}

function requestableMoney(row: UnpaidRow, now: Date, unpaid: Due[]): RequestableMoney | 'stay' | 'checkout' | 'paid' | 'autopay' | 'start' {
  if (row.unit !== 'nights' || row.total_minor === null || !isCurrencyCode(row.currency)) return 'stay'
  if (row.installments_json) return 'checkout'
  const today = localDateAt(now, row.timezone)
  const { autopay, rent_schedule: schedule } = JSON.parse(row.rent_settings_json ?? '{}') as RequestSettings
  const dues = unpaid.filter(due => due.reason !== 'deposit')
  // Money requested pays the oldest month first, so it stops before the first month autopay still has to charge.
  const charged = autopay?.activated_at ? dues.findIndex(due => due.period_start !== null && due.period_start >= autopay.period_start && rentChargedAt(due.due_on, row.timezone) > now.getTime()) : -1
  const owed = charged < 0 ? dues : dues.slice(0, charged)
  const deposit = unpaid.find(due => due.reason === 'deposit')
  if (!owed.length && !deposit) return dues.length ? 'autopay' : 'paid'
  const fallen = owed.filter(entry => entry.due_on <= today)
  const due = fallen.length ? fallen : owed.slice(0, 1)
  const step = stripeAmountStep(row.currency)
  const sum = (entries: Due[]) => Math.floor(entries.reduce((total, entry) => total + entry.owed_minor, 0) / step) * step
  const minimum = Math.max(stripeMinimumCharge(row.currency), step)
  let through = 0
  const gaps = owed.flatMap(({ owed_minor: owes }) => {
    const before = through
    through += owes
    const below = Math.floor(Math.max(through - minimum, before) / step) * step
    const above = Math.floor(through / step) * step
    const from = Math.max(below + 1, minimum)
    return from < above ? [{ from, to: above - 1, below: below >= minimum ? below : null, above }] : []
  })
  const authorizes = Boolean(row.guest_email && row.monthly_rate_minor && !autopay?.activated_at && !schedule?.stopped_on && owed.some(entry => entry.reason === 'rent' && !due.includes(entry)))
  const dueOn = moveInDueOn(bookingDay(row.starts_at, row.timezone), today)
  // Only an authorization can be given before the stay starts and charged on the day.
  const payable = deposit && (dueOn <= today || authorizes) ? { label: deposit.label, owed_minor: deposit.owed_minor, due_on: dueOn } : null
  if (!owed.length && !payable) return 'start'
  return {
    deposit: payable, due, due_minor: sum(due), owed_minor: sum(owed), currency: row.currency,
    minimum_minor: minimum, step_minor: step, gaps,
    autopay: authorizes,
  }
}

/** The stay's money with `amountMinor` more received for no one month, as a paid request leaves it. */
export function moneyWithRequest(stay: LedgerStay, row: StayMoneyRow, amountMinor: number, now = new Date()): StayMoney {
  const paid = { period_start: null, requested: true, captured_minor: amountMinor, refunded_minor: 0 }
  return stayMoney(stay, { ...row, online_payments_json: JSON.stringify([...JSON.parse(row.online_payments_json) as unknown[], paid]) }, now)
}

export interface MoneyRequested {
  amount_minor: number
  sent_at: string
  lines: RequestedCover[]
  /** The day it is charged or due: with the deposit in it, when the stay starts. */
  due_on: string
  /** `sent` waits for the guest, `scheduled` for the day their saved payment method is charged, and `failed` for them to pay another way. */
  state: 'sent' | 'scheduled' | 'failed'
  /** Why the payment the guest approved could not be scheduled. */
  failure: string | null
}

/** The request the guest was sent and has not paid yet. */
export function moneyRequested(row: UnpaidRow): MoneyRequested | null {
  const sent = row.money_request_sent_at
  if (!sent || !row.money_request_open) return null
  const { autopay } = JSON.parse(row.rent_settings_json ?? '{}') as RequestSettings
  const open = row.money_request_state_json ? JSON.parse(row.money_request_state_json) as { covers: RequestedCover[]; failed_at: string | null; authorized: number } : null
  const lines = open?.covers ?? autopay?.requested_covers ?? []
  const sentOn = localDateAt(new Date(sent), row.timezone)
  return { amount_minor: row.money_request_open_minor ?? autopay!.requested_minor!, sent_at: sent, lines, due_on: lines.some(line => line.kind === 'deposit') ? moveInDueOn(bookingDay(row.starts_at, row.timezone), sentOn) : sentOn,
    failure: open ? null : autopay!.failure ?? null,
    state: open?.failed_at || (!open && autopay!.failure) ? 'failed' : open?.authorized ? 'scheduled' : 'sent' }
}

/** One booking as `unpaidQuery` reads it. */
export async function readUnpaidRow(db: DbClient, organizationId: string, bookingId: string): Promise<UnpaidRow | null> {
  const [rows] = await executeBatch(db, [unpaidQuery({ sql: '?', params: [organizationId] }, { sql: '?', params: [bookingId] })], { operation: 'Read what a booking owes' })
  return rows!.results[0] as UnpaidRow | undefined ?? null
}

/** Each booking that owes something now, oldest debt first. */
export function unpaidBookings(rows: readonly UnpaidRow[], now = new Date()): UnpaidBooking[] {
  return rows.flatMap((row) => {
    const owed = bookingDues(row, row, now).filter(due => due.owed)
    if (!owed.length) return []
    const asked = moneyRequested(row)
    if (!row.currency) throw new Error(`Booking ${row.id} owes money and has no currency`)
    return [{
      booking_id: row.id, unit: row.unit, conversation_id: row.conversation_id, guest_name: row.guest_name, product_id: row.product_id, product_kind: row.product_kind,
      product_name: row.product_name, location_id: row.location_id, location_title: row.location_title, currency: row.currency,
      owed_minor: owed.reduce((sum, due) => sum + due.owed_minor, 0), owed_since: owed[0]!.due_on,
      money_requested: asked && { amount_minor: asked.amount_minor, sent_at: asked.sent_at },
      items: owed.map(due => ({ reason: due.reason, label: due.label, period_start: due.period_start, period_end: due.period_end, owed_minor: due.owed_minor, owed_since: due.due_on })),
    }]
  }).sort((left, right) => left.owed_since.localeCompare(right.owed_since) || left.booking_id.localeCompare(right.booking_id))
}

/** Who owes the business, for the people who manage it. */
export async function readUnpaid(db: DbClient, principal: { organizationId: string; role: string }, now = new Date()): Promise<{ bookings: UnpaidBooking[] }> {
  await assertUnpaidReader(principal)
  const [rows] = await executeBatch(db, [unpaidQuery({ sql: '?', params: [principal.organizationId] })], { operation: 'Read unpaid bookings' })
  return { bookings: unpaidBookings(rows!.results as UnpaidRow[], now) }
}

/** The people who manage the business, as a booking's payments are shown only to them. */
export function assertUnpaidReader(principal: { organizationId: string; role: string }) {
  return assertRoleAllows({ organizationId: principal.organizationId, role: principal.role, permissions: { settings: ['update'] }, message: 'Only owners and admins see who owes the business' })
}

/**
 * The payment tasks of one organization's existing debts, written by the same
 * statements its writes use (#2079 shipped stored tasks for what had been
 * computed): run once for data that existed before them, and safe to repeat.
 * Returns what the stored rows owe and what the tasks then say, which match.
 */
export async function writeExistingPaymentTasks(db: DbClient, organizationId: string, options: { write: boolean; now?: Date }) {
  const now = options.now ?? new Date()
  const stamp = now.toISOString()
  const [read] = await executeBatch(db, [unpaidQuery({ sql: '?', params: [organizationId] })], { operation: 'Read existing debts' })
  const rows = read!.results as UnpaidRow[]
  const queries = rows.flatMap(row => [
    ...(row.total_minor !== null ? stayPaymentTaskQueries({ organizationId, now: stamp, stay: { ...ledgerStay(row), id: row.id, product_id: row.product_id }, money: stayMoney(ledgerStay(row), row, now) }) : []),
    depositTaskQuery(organizationId, { sql: '?', params: [row.id] }, stamp),
  ])
  if (options.write) for (let start = 0; start < queries.length; start += MAX_D1_BATCH_STATEMENTS) {
    await executeBatch(db, queries.slice(start, start + MAX_D1_BATCH_STATEMENTS), { operation: 'Write existing payment tasks' })
  }
  const dues = rows.reduce((sum, row) => sum + bookingDues(row, row, now).length, 0)
  const open = await queryFirst<{ n: number }>(db, `SELECT count(*) AS n FROM tasks WHERE organization_id = ? AND kind = '${PAYMENT_TASK_KIND}' AND status = 'open'`, [organizationId])
  return { bookings: rows.length, dues, owed_now: unpaidBookings(rows, now).reduce((sum, booking) => sum + booking.items.length, 0), open_tasks: open?.n ?? 0 }
}
