import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { channelOf, importStayMigration, previewStayMigration, today, verifyStayMigration } from '~/server/domain/stay-migration'
import { listStayHomes, requireManager, type StayAccess, type StayHome } from '~/server/domain/stays'
import { HOSTAWAY_EXPORT_REQUIRED, hostawayExportReservations, readHostawayExport, type ExportReservation, type HostawayExportField } from '~/server/integrations/hostaway'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { isRecord } from '~/server/utils/type-guards'
import { STAY_CALENDAR_DAYS, STAY_PAYMENT_METHODS, type StayPaymentMethod } from '~/shared/bookings'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import type { MigrationListing, MigrationPreview } from '~/shared/stay-migration'

/**
 * The iPhone app's Hostaway move: it names the export's columns its own way, reviews every row of the
 * file, corrects single cells and imports until nothing remains. The plan, the writes and the calendar
 * check are the one migration in stay-migration.ts; this reads the app's answers into it and its rows back.
 */
const COLUMNS = {
  source_id: 'id', source_listing: 'listingMapId', guest_name: 'guestName', check_in_date: 'arrivalDate', check_out_date: 'departureDate',
  adults: 'adults', children: 'children', infants: 'infants', total: 'totalPrice', currency: 'currency', status: 'status', channel: 'channelName',
  channel_booking_id: 'confirmationCode', paid_amount: 'paidAmount', paid_on: 'paidDate', guest_email: 'guestEmail', guest_phone: 'phone', notes: 'hostNote',
} as const satisfies Record<string, HostawayExportField>
const PAYMENT_COLUMNS = { payment_status: ['paymentstatus', 'paidstatus'], payment_method: ['paymentmethod'] }
const FIELDS = [...Object.keys(COLUMNS), ...Object.keys(PAYMENT_COLUMNS)]
const EXPORT_COLUMNS = Object.values(COLUMNS)
const PAYMENT_STATUS: Record<string, 'unpaid' | 'paid' | 'partial' | 'overpaid'> = { unpaid: 'unpaid', notpaid: 'unpaid', paid: 'paid', partial: 'partial', partiallypaid: 'partial', overpaid: 'overpaid' }
const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
const isPaymentMethod = (value: string | undefined): value is StayPaymentMethod => STAY_PAYMENT_METHODS.some(method => method === value)

type Env = Parameters<typeof importStayMigration>[1]
interface ReviewBlock { product_id: string; from: string; to: string; note: string | null }
interface Row {
  row_number: number
  source_id: string
  source_listing: string
  product_id: string | null
  source: Record<string, string>
  raw: Record<string, string>
  stay: ReturnType<typeof reviewedStay> | null
  state: 'ready' | 'existing' | 'skipped' | 'needs_attention'
  issues: string[]
  existing_booking_id: string | null
  imported_source: boolean
  skip_reason: string | null
}

function fail(status: number, code: string, message: string): never {
  throw new HTTPError({ statusCode: status, message, data: { code } })
}
function strings(value: unknown): Record<string, string> {
  if (!isRecord(value) || Object.values(value).some(entry => typeof entry !== 'string')) return fail(422, 'MIGRATION_MAPPING_INVALID', 'Column, property and correction choices must be text')
  return value as Record<string, string>
}
const homeFields = (home: StayHome) => ({ product_id: home.product_id, name: home.internal_name, currency: home.currency, timezone: home.timezone, channel_connected: home.channel?.status === 'connected' })

/** The payment a row records. A channel holds its own guests' payments, so only a direct stay brings one. */
function payment(source: Record<string, string>, reservation: ExportReservation): Pick<ExportReservation, 'paidAmount' | 'paidDate' | 'paidMethod'> {
  const status = PAYMENT_STATUS[normalized(source.payment_status ?? '')]
  if (!status) throw new Error('Payment status must explicitly say unpaid, paid, partially paid or overpaid')
  const { paidAmount: paid, paidDate, totalPrice: total } = reservation
  if (status === 'unpaid') {
    if (paid) throw new Error('An unpaid stay cannot also have money recorded as paid')
    return {}
  }
  if (channelOf(reservation.channelName) !== 'direct') return {}
  if (!paid || total === null || (status === 'paid' && paid !== total) || (status === 'partial' && paid >= total) || (status === 'overpaid' && paid <= total)) throw new Error('The recorded payment amount does not agree with the payment status and total')
  if (!isPaymentMethod(source.payment_method)) throw new Error(`Supply the actual payment method: ${STAY_PAYMENT_METHODS.join(', ')}`)
  return { paidAmount: paid, paidDate, paidMethod: source.payment_method }
}

function reviewedStay(reservation: ExportReservation, listing: MigrationListing, stay: MigrationListing['stays'][number], source: Record<string, string>, home: StayHome) {
  const minor = (amount: number) => Math.round(amount * 10 ** currencyFractionDigits(home.currency))
  return {
    source_id: stay.source_id, source_listing: listing.listing_id, product_id: home.product_id, guest_name: stay.guest_name,
    guest_email: reservation.guestEmail, guest_phone: reservation.phone, check_in_date: stay.check_in_date, check_out_date: stay.check_out_date,
    adults: reservation.adults!, children: reservation.children ?? 0, infants: reservation.infants ?? 0, total_minor: minor(reservation.totalPrice!), currency: home.currency,
    channel: stay.channel!, channel_booking_id: stay.channel === 'direct' ? null : reservation.confirmationCode,
    payment_status: PAYMENT_STATUS[normalized(source.payment_status ?? '')]!,
    payment: reservation.paidAmount && reservation.paidDate && reservation.paidMethod ? { amount_minor: minor(reservation.paidAmount), paid_on: reservation.paidDate, method: reservation.paidMethod } : null,
    notes: reservation.hostNote,
  }
}

async function fingerprintOf(access: StayAccess, input: unknown) {
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([access.organizationId, sorted(input)])))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The app's answers and its file, read once: the reservations the migration takes, each row's own problem, and the choices still missing. */
async function readReview(db: DbClient, access: StayAccess, body: unknown) {
  requireManager(access)
  if (!isRecord(body)) return fail(422, 'MIGRATION_INPUT_REQUIRED', 'Upload an export')
  const { csv, date_format, decimal_format, blocks: entered = [] } = body
  const columns = strings(body.columns), matched = strings(body.homes)
  if (body.overrides !== undefined && !isRecord(body.overrides)) return fail(422, 'MIGRATION_OVERRIDES_INVALID', 'Corrections must name source fields')
  const overrides = Object.fromEntries(Object.entries(body.overrides ?? {}).map(([id, cells]) => [id, strings(cells)]))
  const reviewed = Array.isArray(body.blocks_reviewed) ? body.blocks_reviewed.map(String) : []
  const { headers, rows: records, suggested } = readHostawayExport(csv)
  const homes = await listStayHomes(db, access)

  const issues: string[] = []
  const chosen = Object.values(columns).filter(Boolean)
  if (chosen.some(header => !headers.includes(header))) issues.push('A chosen column is not in this export')
  if (new Set(chosen).size !== chosen.length) issues.push('Each source column can supply only one field')
  if ([...HOSTAWAY_EXPORT_REQUIRED].some(field => !columns[Object.keys(COLUMNS).find(key => COLUMNS[key as keyof typeof COLUMNS] === field)!]) || !columns.payment_status) issues.push('Match every required column')
  if (date_format !== 'iso' && date_format !== 'mdy' && date_format !== 'dmy') issues.push('Choose the date format used in the export')
  if (decimal_format !== 'dot' && decimal_format !== 'comma') issues.push('Choose the decimal format used in the export')
  const targets = Object.values(matched).filter(Boolean)
  if (new Set(targets).size !== targets.length) issues.push('Two Hostaway properties are matched to the same Blawby home; give each its own home')
  const from = homes.length ? today(homes[0]!.timezone) : ''
  const blocks = (Array.isArray(entered) ? entered : []).flatMap((block, index): ReviewBlock[] => {
    const { product_id, from: start, to, note } = isRecord(block) ? block : {}
    const home = homes.find(home => home.product_id === product_id)
    if (!home || !isValidCalendarDate(start) || !isValidCalendarDate(to) || start >= to || to > addLocalDays(from, STAY_CALENDAR_DAYS) || note !== undefined && note !== null && (typeof note !== 'string' || note.length > 1000)) {
      issues.push(`Blocked range ${index + 1} needs one of your homes, a last date after its first within the next ${STAY_CALENDAR_DAYS} days, and a note of at most 1,000 characters`)
      return []
    }
    // A range that has begun blocks the nights still ahead; one that has ended blocks nothing.
    return to <= from ? [] : [{ product_id: home.product_id, from: start < from ? from : start, to, note: typeof note === 'string' && note.trim() ? note.trim() : null }]
  })
  const productIds = [...new Set([...targets, ...reviewed, ...blocks.map(block => block.product_id)])].sort()
  if (productIds.some(id => !homes.some(home => home.product_id === id))) return fail(422, 'MIGRATION_MAPPING_INVALID', 'A property match names a home outside this business')
  for (const id of productIds) if (!reviewed.includes(id)) issues.push(`Check manual blocked dates for ${homes.find(home => home.product_id === id)!.internal_name}`)

  const reservations = new Map<Row, ExportReservation>()
  const rows = records.map((cells, index): Row => {
    const raw = Object.fromEntries(headers.map((header, at) => [header, cells[at] ?? '']))
    const source = Object.fromEntries(FIELDS.map(field => [field, columns[field] ? raw[columns[field]] ?? '' : '']))
    Object.assign(source, overrides[source.source_id!])
    const row: Row = { row_number: index + 2, source_id: source.source_id!, source_listing: source.source_listing!, product_id: matched[source.source_listing!] || null, source, raw,
      stay: null, state: 'needs_attention', issues: [], existing_booking_id: null, imported_source: false, skip_reason: null }
    try {
      const [reservation] = hostawayExportReservations({ headers: EXPORT_COLUMNS, rows: [Object.keys(COLUMNS).map(field => source[field]!)], suggested: {} },
        Object.fromEntries(EXPORT_COLUMNS.map(field => [field, field])), date_format, decimal_format)
      if (!reservation) Object.assign(row, { state: 'skipped', skip_reason: `Source reservation is ${source.status}` })
      else {
        const { paidAmount: _amount, paidDate: _date, ...unpaid } = reservation
        reservations.set(row, { ...unpaid, channelReservationId: reservation.confirmationCode, ...(reservation.status === 'ownerStay' ? {} : payment(source, reservation)) })
      }
    } catch (error) {
      // The row's own problem is what the host corrects on the review.
      row.issues.push(error instanceof Error ? error.message : String(error))
    }
    return row
  })
  for (const [id, same] of Map.groupBy(rows, row => row.source_id)) if (id && same.length > 1) for (const row of same) {
    reservations.delete(row)
    row.state = 'needs_attention'
    row.issues.push('The Hostaway reservation ID occurs more than once in this file')
  }
  const suggestedColumns = Object.fromEntries([
    ...Object.entries(COLUMNS).map(([field, key]) => [field, suggested[key] || (key === 'confirmationCode' ? suggested.channelReservationId : '')]),
    ...Object.entries(PAYMENT_COLUMNS).map(([field, names]) => [field, headers.find(header => names.includes(normalized(header)))]),
  ].filter(([, header]) => header)) as Record<string, string>
  return {
    homes, headers, suggestedColumns, rows, reservations, issues, productIds,
    fingerprint: await fingerprintOf(access, { csv, columns, date_format, decimal_format, homes: matched, overrides, blocks: entered, blocks_reviewed: reviewed }),
    // A home checked for blocked dates belongs to the move even when nothing in the file is matched to it.
    input: { csv, blocks, homes: { ...Object.fromEntries(Object.entries(matched).filter(([, id]) => id)), ...Object.fromEntries(productIds.filter(id => !targets.includes(id)).map(id => [`block:${id}`, ''])) } },
    draft: { homes, reservations: [...reservations.values()] },
  }
}
type Review = Awaited<ReturnType<typeof readReview>>

/** Each row as the migration sees it. */
function present({ homes, headers, suggestedColumns, rows: read, reservations, issues, productIds, fingerprint }: Review, plan: MigrationPreview) {
  const rows = read.map((row): Row => {
    const reservation = reservations.get(row)
    if (!reservation) return row
    const listing = plan.listings.find(listing => listing.listing_id === row.source_listing)
    const stay = listing?.stays.find(stay => stay.source_id === row.source_id)
    if (reservation.status === 'ownerStay' && listing && !listing.product_id) return { ...row, issues: ['Choose the Blawby home for this listing'] }
    if (reservation.status === 'ownerStay' && listing) return { ...row, state: 'skipped', skip_reason: 'An owner stay moves as blocked dates' }
    if (!listing || !stay) return { ...row, state: 'skipped', skip_reason: 'This stay has already ended' }
    const home = homes.find(home => home.product_id === listing.product_id)
    return { ...row, state: stay.state, issues: stay.issue ? [stay.issue] : [], existing_booking_id: stay.booking_id, imported_source: stay.imported_source,
      skip_reason: stay.state === 'existing' ? 'Already in Blawby' : null,
      stay: home && stay.channel && reservation.adults !== null && reservation.totalPrice !== null && isCurrencyCode(reservation.currency ?? '') && reservation.currency === home.currency
        ? reviewedStay(reservation, listing, stay, row.source, home) : null }
  })
  const counts = { ready: 0, existing: 0, skipped: 0, needs_attention: 0 }
  for (const row of rows) counts[row.state]++
  return {
    headers, suggested_columns: suggestedColumns,
    // An owner stay's listing needs its home too: its nights move as blocked dates.
    source_listings: [...new Set([...rows.filter(row => row.state !== 'skipped').map(row => row.source_listing).filter(Boolean), ...plan.listings.map(listing => listing.listing_id).filter(id => read.some(row => row.source_listing === id && reservations.has(row)))])].sort(),
    rows, homes: homes.map(homeFields), issues, fingerprint, can_import: issues.length === 0 && counts.needs_attention === 0 && productIds.length > 0, counts,
  }
}

export async function reviewStayMigration(db: DbClient, env: Env, access: StayAccess, body: unknown) {
  const review = await readReview(db, access, body)
  return present(review, await previewStayMigration(db, env, access, review.input, review.draft))
}

/** The review the app approved, unchanged since. */
async function approved(db: DbClient, env: Env, access: StayAccess, body: unknown) {
  const review = await readReview(db, access, body)
  if (!isRecord(body) || body.fingerprint !== review.fingerprint) fail(409, 'MIGRATION_SOURCE_CHANGED', 'The export or migration choices changed; review the preview again')
  const plan = await previewStayMigration(db, env, access, review.input, review.draft)
  const before = present(review, plan)
  if (!before.can_import) fail(409, 'MIGRATION_NEEDS_ATTENTION', 'Resolve the migration preview issues before importing')
  return { review, plan, before }
}

export async function importStayMigrationReview(db: DbClient, env: Env, access: StayAccess, body: unknown) {
  const { review, plan, before } = await approved(db, env, access, body)
  const saved = await importStayMigration(db, env, access, review.input, review.draft)
  const after = present(review, saved)
  const outcomes = after.rows.map((row, index) => {
    const state = row.state === 'skipped' ? 'skipped' as const : row.state !== 'existing' ? 'pending' as const : before.rows[index]!.state === 'existing' ? 'existing' as const : 'imported' as const
    return { source_id: row.source_id, booking_id: row.existing_booking_id, state, detail: row.skip_reason, committed: state === 'imported' }
  })
  const missing = (from: MigrationPreview, block: { product_id: string; from: string; to: string }) => from.listings.some(listing => listing.product_id === block.product_id && listing.blocks.some(range => range.from < block.to && range.to > block.from))
  const outcome = (block: { product_id: string; from: string; to: string }, note: string | null) => {
    const pending = missing(saved, block)
    return { product_id: block.product_id, from: block.from, to: block.to, note, state: pending ? 'pending' as const : 'saved' as const, detail: null, committed: !pending && missing(plan, block) }
  }
  // The app counts saved blocks as progress, and an owner stay's nights are blocks the file brought rather than the host.
  const entered = review.input.blocks
  const blocks = [...entered.map(block => outcome(block, block.note)), ...plan.listings.flatMap(({ product_id, blocks }) => product_id === null ? [] : blocks
    .filter(range => !entered.some(block => block.product_id === product_id && block.from === range.from && block.to === range.to)).map(range => outcome({ product_id, ...range }, null)))]
  const count = (state: typeof outcomes[number]['state']) => outcomes.filter(outcome => outcome.state === state).length
  const receipt = { fingerprint: review.fingerprint, imported: count('imported'), existing: count('existing'), skipped: count('skipped'), failed: 0, remaining: saved.remaining, has_more: saved.remaining > 0, outcomes, blocks }
  await executeBatch(db, [organizationEventQuery({ organizationId: access.organizationId, actorId: access.actorId, eventType: 'stay.migration_imported', entityType: 'stay_migration', entityId: review.fingerprint,
    context: access.audit, metadata: { source: 'hostaway', fingerprint: review.fingerprint }, afterState: receipt })], { operation: 'Record Hostaway migration receipt' })
  return receipt
}

export async function verifyStayMigrationReview(db: DbClient, env: Env, access: StayAccess, body: unknown) {
  const { review } = await approved(db, env, access, body)
  const requested = isRecord(body) ? body.product_ids : undefined
  const { homes } = await verifyStayMigration(db, env, access, { ...review.input, product_ids: requested }, review.draft)
  const scope_complete = homes.length === review.productIds.length
  return {
    fingerprint: review.fingerprint, state: scope_complete && homes.every(home => home.state === 'verified') ? 'verified' as const : 'needs_attention' as const, issues: [],
    checked_at: new Date().toISOString(), product_ids: homes.map(home => home.product_id), all_product_ids: review.productIds, scope_complete, homes,
  }
}

/** The homes a move can fill and the receipt of the last one. */
export async function stayMigrationContext(db: DbClient, access: StayAccess) {
  requireManager(access)
  const homes = await listStayHomes(db, access)
  // One move imports in several requests; each receipt counts only its own, so the last one is read with what the whole move brought.
  const event = await queryFirst<{ occurred_at: string; payload_json: string; imported_ids: string }>(db, `WITH last AS (SELECT occurred_at, payload_json FROM activity_entries WHERE organization_id = ? AND event_name = 'stay.migration_imported' ORDER BY occurred_at DESC, rowid DESC LIMIT 1)
    SELECT last.occurred_at, last.payload_json, (SELECT json_group_array(DISTINCT json_extract(outcome.value, '$.source_id')) FROM activity_entries entry, json_each(entry.payload_json, '$.afterState.outcomes') outcome
      WHERE json_extract(outcome.value, '$.state') = 'imported' AND entry.organization_id = ? AND entry.event_name = 'stay.migration_imported'
      AND json_extract(entry.payload_json, '$.afterState.fingerprint') = json_extract(last.payload_json, '$.afterState.fingerprint')) AS imported_ids FROM last`, [access.organizationId, access.organizationId])
  if (!event) return { homes: homes.map(homeFields), recent_import: null }
  const last = JSON.parse(event.payload_json).afterState as Awaited<ReturnType<typeof importStayMigrationReview>>
  const imported = new Set(JSON.parse(event.imported_ids) as string[])
  const receipt = { ...last, imported: imported.size, existing: last.outcomes.filter(outcome => outcome.state === 'existing' && !imported.has(outcome.source_id)).length }
  return { homes: homes.map(homeFields), recent_import: { fingerprint: receipt.fingerprint, occurred_at: event.occurred_at, receipt } }
}
