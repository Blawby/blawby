import { stayHostClosedSql } from './stays'
import { HTTPError } from 'nitro'
import { executeBatch, type DbClient } from '~/server/db'
import { saveSeasonalRule } from '~/server/domain/seasonal-rules'
import { createStay, listStayHomes, refusedStayField, requireManager, setStayNightsAtHomes, updateStayHome, verifyStayCalendarsOccupancy, type StayAccess, type StayHome } from '~/server/domain/stays'
import { hostawayAccount, hostawaySeasonalRule, hostawayExportReservations, readHostawayCredentials, readHostawayExport, type ExportReservation, type HostawayCalendarDay, type HostawayListing, type HostawayReservation, type HostawaySeason, type HostawaySeasonalRule } from '~/server/integrations/hostaway'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { bookingDay } from '~/server/domain/requests'
import { monthlyRatePeriods, monthlyRateTotal } from '~/shared/stay-installments'
import { currencyFractionDigits } from '~/shared/currencies'
import { MAX_STAY_NIGHTS, STAY_BOOKING_LEAD_TIMES, STAY_CALENDAR_DAYS, STAY_GAP_NIGHTS, stayWeekday, parseStayCalendarRules, type StayCalendarRules, type StayPricingRule } from '~/shared/bookings'
import type { StayChannel } from '~/shared/stay-channels'
import type { MigrationListing, MigrationPreview, MigrationRange, MigrationRules, MigrationStay, MigrationVerification } from '~/shared/stay-migration'

/**
 * The move from Hostaway, read from the host's Hostaway account: each listing's
 * minimum stay, gap nights and weekly and monthly discounts, the minimums the
 * host set on dates, blocked dates and every stay that has not ended, onto the
 * Blawby home that shares its Airbnb listing or the one the host picks.
 * Re-running it writes only what a home does not already hold.
 */
type Source = Omit<HostawayListing, 'id'> & { id: string | number }
type Reservation = HostawayReservation | ExportReservation
type MigrationEnv = Parameters<typeof createStay>[1] & Parameters<typeof updateStayHome>[0]
const WRITES_PER_CALL = 8
const keyFor = (sourceId: string) => `hostaway:${sourceId}`

function fail(status: number, code: string, message: string): never {
  throw new HTTPError({ statusCode: status, message, data: { code } })
}
export function today(timezone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
function nights(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = from; date < to; date = addLocalDays(date, 1)) dates.push(date)
  return dates
}
/** Consecutive dates with the same value, as [from, to) ranges. */
function ranges<T>(days: Array<{ date: string; value: T }>): Array<MigrationRange & { value: T }> {
  const out: Array<MigrationRange & { value: T }> = []
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = out.at(-1)
    if (last && last.to === day.date && last.value === day.value) last.to = addLocalDays(day.date, 1)
    else out.push({ from: day.date, to: addLocalDays(day.date, 1), value: day.value })
  }
  return out
}
/** Hostaway keeps a discount as the share of the price paid: 0.85 is 15% off. */
function importedRent(source: Reservation, currency: StayHome['currency']) {
  const scale = 10 ** currencyFractionDigits(currency)
  const monthly = 'monthlyRate' in source && source.monthlyRate ? Math.round(source.monthlyRate * scale) : null
  const paid = 'paidAmount' in source && source.paidAmount && source.paidDate
    ? { amount_minor: Math.round(source.paidAmount * scale), paid_on: source.paidDate, method: 'paidMethod' in source && source.paidMethod ? source.paidMethod : 'other', ...('paidPeriod' in source && source.paidPeriod ? { period_start: source.paidPeriod } : {}) }
    : null
  return { monthly, paid, rent_due_day: 'rentDueDay' in source ? source.rentDueDay : undefined }
}

function percent(factor: number | string | null): number | null {
  const value = factor === null || factor === '' ? NaN : Number(factor)
  const off = Math.round((1 - value) * 100)
  return Number.isFinite(off) && off >= 1 && off <= 99 ? off : null
}
/** Hostaway's API does not share its gap-nights setting, so the host copies it; until then the home keeps its own. */
function rulesOf(listing: Source, gap: number | null | undefined, home: StayHome | null): MigrationRules {
  const lead = listing.airbnbBookingLeadTime
  return { min_nights: listing.minNights, gap_nights: gap === undefined ? home?.calendar_rules?.gap_nights ?? null : gap,
    weekly_percent: percent(listing.weeklyDiscount), monthly_percent: percent(listing.monthlyDiscount),
    booking_lead_time: typeof lead === 'number' && (STAY_BOOKING_LEAD_TIMES as readonly number[]).includes(lead) ? lead : home?.calendar_rules?.booking_lead_time ?? null }
}
/** A minimum Hostaway shows on a day between two bookings may be its own gap adjustment, so only days outside such a gap are the host's. */
function hostMinimums(days: HostawayCalendarDay[], listed: (date: string) => number | null) {
  const sorted = withinWindow(days)
  const inGap = new Set<string>()
  for (let start = 0; start < sorted.length;) {
    if (sorted[start]!.status !== 'available') { start++; continue }
    let end = start
    while (end < sorted.length && sorted[end]!.status === 'available') end++
    if (start > 0 && end < sorted.length && end - start <= STAY_GAP_NIGHTS.max) for (let at = start; at < end; at++) inGap.add(sorted[at]!.date)
    start = end
  }
  return ranges(sorted.filter(day => day.status === 'available' && day.minimumStay && day.minimumStay !== listed(day.date) && !inGap.has(day.date))
    .map(day => ({ date: day.date, value: day.minimumStay! }))).map(({ value, ...range }) => ({ ...range, min_stay_arrival: value }))
}
/** The calendar less the blocked run that reaches its end: Hostaway's booking window, which is not a closure. */
function withinWindow(days: HostawayCalendarDay[]): HostawayCalendarDay[] {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date))
  let end = sorted.length
  while (end > 0 && sorted[end - 1]!.status === 'blocked') end--
  return sorted.slice(0, end)
}
function manualBlocks(days: HostawayCalendarDay[]): string[] {
  return withinWindow(days).filter(day => day.status === 'blocked').map(day => day.date)
}
function gapChoice(value: unknown): number | null | undefined {
  if (value === null || value === '') return null
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= STAY_GAP_NIGHTS.max) return value
  if (value === undefined) return undefined
  return fail(422, 'MIGRATION_GAP_NIGHTS', `Gap nights must be a whole number from 1 to ${STAY_GAP_NIGHTS.max}, or empty for off`)
}
/** Hostaway's weekly and monthly discounts are Airbnb's length-of-stay rules for 7 and 28 nights. */
const WEEK = 7, MONTH = 28
const stayed = (home: StayHome, nights: number) => home.calendar_rules?.pricing_rules?.find(rule => rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' && rule.threshold_one === nights)?.price_change ?? null
function currentRules(home: StayHome): MigrationRules {
  return { min_nights: home.min_nights, gap_nights: home.calendar_rules?.gap_nights ?? null, weekly_percent: stayed(home, WEEK), monthly_percent: stayed(home, MONTH),
    booking_lead_time: home.calendar_rules?.booking_lead_time ?? null }
}
/** The home's calendar rules with the Hostaway listing's gap nights, weekly and monthly discounts and advance notice; its other rules stay. */
function calendarRules(home: StayHome, rules: MigrationRules): StayCalendarRules | null {
  const { gap_nights: _gap, booking_lead_time: _lead, pricing_rules, ...kept } = home.calendar_rules ?? {}
  const others = (pricing_rules ?? []).filter(rule => !(rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' && (rule.threshold_one === WEEK || rule.threshold_one === MONTH)))
  const hostaway: StayPricingRule[] = ([[WEEK, rules.weekly_percent], [MONTH, rules.monthly_percent]] as const).flatMap(([nights, percent]) => percent ? [{ rule_type: 'STAYED_AT_LEAST_X_DAYS' as const, threshold_one: nights, price_change: percent }] : [])
  const discounts = [...others, ...hostaway]
  return parseStayCalendarRules({ ...kept, ...(rules.gap_nights ? { gap_nights: rules.gap_nights } : {}), ...(rules.booking_lead_time !== null ? { booking_lead_time: rules.booking_lead_time } : {}),
    ...(discounts.length ? { pricing_rules: discounts } : {}) }, kept.weekend_adjustment_percent)
}
const sameRules = (a: StayCalendarRules | null, b: StayCalendarRules | null) => JSON.stringify(parseStayCalendarRules(a, a?.weekend_adjustment_percent)) === JSON.stringify(parseStayCalendarRules(b, b?.weekend_adjustment_percent))
function airbnbId(listing: Source): string | null {
  return /\/rooms\/(\d+)/.exec(listing.airbnbListingUrl ?? '')?.[1] ?? null
}
export function channelOf(name: string): StayChannel | null {
  const key = name.toLowerCase().replace(/[^a-z]/g, '')
  if (key.startsWith('airbnb')) return 'airbnb'
  if (['homeaway', 'vrbo', 'vrboical'].includes(key)) return 'vrbo'
  if (key === 'bookingcom') return 'booking_com'
  if (['direct', 'hostaway', 'hostawaydirect', 'hostawaybookingengine', 'website', 'bookingengine', 'wordpress', 'partner'].includes(key)) return 'direct'
  return null
}
/** The channel's own reference for a reservation; a direct stay has none. */
const channelCode = (source: Reservation, channel: StayChannel | null) => channel === 'airbnb' ? source.confirmationCode || source.channelReservationId : channel === 'direct' ? null : source.channelReservationId
const HELD = ['new', 'modified']

/** The stay a reservation becomes. The review judges exactly these fields and the import writes them. */
function stayInput(source: Reservation, home: StayHome) {
  return {
    guest_name: source.guestName, guest_email: source.guestEmail || null, guest_phone: source.phone || null, check_in_date: source.arrivalDate, check_out_date: source.departureDate,
    adults: Math.max(1, source.adults ?? source.numberOfGuests ?? 1), children: source.children ?? 0, infants: source.infants ?? 0,
    total_minor: Math.round((source.totalPrice ?? 0) * 10 ** currencyFractionDigits(home.currency)), monthly_rate_minor: importedRent(source, home.currency).monthly, private_notes: source.hostNote || null,
  }
}
/** What a host corrects when a stay's own fields would be refused. */
const FIELD_ISSUES: Record<string, string> = {
  guest_email: 'Enter the guest’s real email address, or leave it empty', guest_phone: 'The guest’s phone number needs its country calling code, such as +66 81 234 5678',
  guest_name: 'The guest’s name is longer than 200 characters', private_notes: 'The notes are longer than 2,000 characters',
  adults: 'A stay takes up to 99 adults', children: 'A stay takes up to 99 children', infants: 'A stay takes up to 99 infants',
  check_out_date: `A stay is at most ${MAX_STAY_NIGHTS} nights`, monthly_rate_minor: 'Each month of the stay must come to an amount', total_minor: 'The total is not an amount Blawby can save',
}
function fieldIssue(env: MigrationEnv, source: Reservation, home: StayHome): string | null {
  if (keyFor(String(source.id)).length > 200) return 'The Hostaway reservation ID is too long'
  const field = refusedStayField(env, stayInput(source, home), home)
  return field === null ? null : FIELD_ISSUES[field] ?? 'Correct this booking in the export'
}

interface ExistingStay { id: string; product_id: string; channel: string; channel_booking_id: string | null; idempotency_key: string | null; status: string; starts_at: string; ends_at: string; timezone: string }
interface HomeNight { product_id: string; date: string; closed: number; min_stay_arrival: number | null; seasonal_rule_id: string | null; booked: number }

interface Plan {
  homes: StayHome[]
  source: { providerListings: HostawayListing[]; reservations: Reservation[]; calendars: ReadonlyArray<readonly [string, HostawayCalendarDay[]]>; seasonalRules: HostawaySeasonalRule[]; seasons: ReadonlyArray<readonly [string, HostawaySeason[]]> }
  seasonalRules: Array<ReturnType<typeof hostawaySeasonalRule> & { saved_id: string | undefined }>
  listings: Array<MigrationListing & { reservations: Reservation[]; closed: string[]; rules_pending: boolean }>
}
type ExportDraft = { homes: StayHome[]; reservations: ExportReservation[] }

async function plan(db: DbClient, env: MigrationEnv, access: StayAccess, body: unknown, draft?: ExportDraft, source?: Plan['source']): Promise<Plan> {
  requireManager(access)
  const input = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {}
  const csv = typeof input.csv === 'string'
  const field = (name: string): Record<string, unknown> => {
    const value = input[name]
    return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  }
  const choices = field('homes')
  const gaps = field('gap_nights')
  const kept = field('keep_rules')
  const homes = draft?.homes ?? await listStayHomes(db, access)
  if (!homes.length) fail(409, 'MIGRATION_HOMES_REQUIRED', 'Add your Airbnb homes to Blawby before moving from Hostaway')
  const from = today(homes[0]!.timezone)
  const to = addLocalDays(from, STAY_CALENDAR_DAYS)
  const account = source || (csv && !input.account_id && !input.client_secret) ? null : await hostawayAccount(readHostawayCredentials(body))
  const [providerListings, reservations] = source ? [source.providerListings, source.reservations] : await Promise.all([
    account ? account.listings() : [],
    csv ? draft?.reservations ?? hostawayExportReservations(readHostawayExport(input.csv), input.columns, input.date_format, input.decimal_format) : account!.reservations(from),
  ])
  const heldReservations = reservations.filter(stay => stay.departureDate >= from)
  // An import is refused for any night its stay takes, so a stay under way or past the calendar's end is judged on all of them.
  const firstNight = heldReservations.reduce((first, stay) => stay.arrivalDate < first ? stay.arrivalDate : first, from)
  const lastNight = heldReservations.reduce((last, stay) => stay.departureDate > last ? stay.departureDate : last, to)
  const byListing = new Map(providerListings.map(listing => [String(listing.id), listing]))
  const enteredBlocks = readMigrationBlocks(input.blocks, homes, from, to)
  const listingIds = new Set([...heldReservations.map(stay => String(stay.listingMapId)), ...Object.keys(choices), ...enteredBlocks.map(block => `block:${block.product_id}`)])
  const sources: Source[] = csv ? [...listingIds].filter(id => !id.startsWith('block:') || !Object.values(choices).includes(id.slice(6))).map(id => {
    const provider = byListing.get(id)
    const home = homes.find(entry => entry.product_id === id.slice(6))
    return provider ?? { id, name: home?.internal_name ?? id, internalListingName: null, minNights: 1, weeklyDiscount: null, monthlyDiscount: null, airbnbListingUrl: null, airbnbBookingLeadTime: null }
  }) : providerListings
  const calendars = source?.calendars ?? (account ? await account.paced(providerListings.filter(listing => sources.some(source => String(source.id) === String(listing.id))),
    async listing => [String(listing.id), await account.calendar(listing.id, from, addLocalDays(to, -1))] as const) : [])
  const hostawayRules = source?.seasonalRules ?? (account ? await account.seasonalRules() : [])
  const seasons = source?.seasons ?? (account && hostawayRules.length ? await account.paced(providerListings.filter(listing => sources.some(source => String(source.id) === String(listing.id))),
    async listing => [String(listing.id), await account.seasons(listing.id, from, addLocalDays(to, -1))] as const) : [])
  const [airbnbResult, existingResult, nightResult, ruleResult] = await executeBatch(db, [
    { query: 'SELECT product_id, listing_id FROM product_airbnb_listings WHERE organization_id = ? AND product_id IS NOT NULL', params: [access.organizationId] },
    { query: `SELECT id, product_id, channel, channel_booking_id, idempotency_key, status, starts_at, ends_at, timezone FROM bookings WHERE organization_id = ? AND product_session_id IS NULL
      AND (idempotency_key IN (SELECT value FROM json_each(?)) OR channel_booking_id IN (SELECT value FROM json_each(?)))`,
      params: [access.organizationId, JSON.stringify(heldReservations.map(stay => keyFor(String(stay.id)))), JSON.stringify(heldReservations.flatMap(stay => [stay.confirmationCode, stay.channelReservationId].filter(Boolean)))] },
    { query: `SELECT home.product_id, n.date, CASE WHEN ${stayHostClosedSql('home', 'n.date')} THEN 1 ELSE 0 END AS closed, CASE WHEN home.product_id = n.product_id THEN n.min_stay_arrival END AS min_stay_arrival, CASE WHEN home.product_id = n.product_id THEN n.seasonal_rule_id END AS seasonal_rule_id, 0 AS booked FROM product_nights n JOIN product_stay_configs source ON source.organization_id = n.organization_id AND source.product_id = n.product_id JOIN product_stay_configs home ON home.organization_id = n.organization_id AND (home.product_id = source.product_id OR (home.unit_id IS NOT NULL AND home.unit_id = source.unit_id)) WHERE n.organization_id = ? AND n.date >= ? AND n.date < ?
      UNION ALL SELECT product_id, date, 0, NULL, NULL, 1 FROM occupied_stay_nights WHERE organization_id = ? AND date >= ? AND date < ?`, params: [access.organizationId, from, to, access.organizationId, firstNight, lastNight] },
    { query: 'SELECT id, idempotency_key FROM seasonal_rules WHERE organization_id = ? AND idempotency_key IN (SELECT value FROM json_each(?))',
      params: [access.organizationId, JSON.stringify(hostawayRules.map(rule => keyFor(String(rule.id))))] },
  ], { operation: 'read Hostaway migration inventory' })
  const savedRules = new Map((ruleResult!.results as Array<{ id: string; idempotency_key: string }>).map(row => [row.idempotency_key, row.id]))
  // A season with nothing Blawby can take from it but its price has no rule to move.
  const seasonalRules = hostawayRules.map(hostawaySeasonalRule).map(rule => ({ ...rule, saved_id: savedRules.get(keyFor(String(rule.id))) }))
  const airbnb = airbnbResult!.results as { product_id: string; listing_id: string }[]
  const existing = existingResult!.results as ExistingStay[]
  const homeNights = nightResult!.results as HomeNight[]
  const nightAt = new Map<string, HomeNight>()
  for (const night of homeNights) {
    const key = `${night.product_id} ${night.date}`
    const known = nightAt.get(key)
    nightAt.set(key, known ? { ...known, booked: known.booked || night.booked, closed: known.closed || night.closed, min_stay_arrival: known.min_stay_arrival ?? night.min_stay_arrival, seasonal_rule_id: known.seasonal_rule_id ?? night.seasonal_rule_id } : night)
  }
  // A home the host picked, or one an earlier listing already matched, is not matched again automatically.
  const taken = new Set(Object.values(choices).filter((value): value is string => typeof value === 'string' && value !== ''))
  const calendarById = new Map(calendars)
  const seasonsById = new Map(seasons)
  const listings = sources.map((source): Plan['listings'][number] => {
    const id = String(source.id)
    const shared = airbnbId(source)
    const found = shared ? airbnb.find(row => row.listing_id === shared)?.product_id ?? null : null
    const automatic = typeof choices[id] !== 'string' && found && !taken.has(found) ? found : null
    if (automatic) taken.add(automatic)
    // A listing the host has answered for takes that answer, '' being "not moving"; otherwise the home sharing its Airbnb listing.
    const answered = typeof choices[id] === 'string'
    const chosen = answered && homes.some(home => home.product_id === choices[id]) ? choices[id] as string : null
    const home = homes.find(home => home.product_id === (id.startsWith('block:') ? id.slice(6) : answered ? chosen : automatic)) ?? null
    const fromProvider = byListing.has(id)
    const rules = fromProvider || !home ? rulesOf(source, gapChoice(gaps[id]), home) : currentRules(home)
    const days = calendarById.get(id) ?? []
    const held = heldReservations.filter(stay => String(stay.listingMapId) === id)
    const owner = held.filter(stay => stay.status === 'ownerStay').flatMap(stay => nights(stay.arrivalDate < from ? from : stay.arrivalDate, stay.departureDate))
    const manual = home ? enteredBlocks.filter(block => block.product_id === home.product_id).flatMap(block => nights(block.from, block.to)) : []
    const blockDates = [...new Set([...manualBlocks(days), ...owner, ...manual])].filter(date => date >= from && date < to)
    // A date in a season takes the season's minimum, unless the host gave that date another.
    const seasonOf = new Map((seasonsById.get(id) ?? []).flatMap(season => {
      const rule = seasonalRules.find(rule => rule.id === season.seasonalRule.id)
      return rule?.holds ? nights(season.from, addLocalDays(season.to, 1)).filter(date => date >= from && date < to).map(date => [date, rule] as const) : []
    }))
    const seasonMinimum = (date: string) => {
      const season = seasonOf.get(date)?.input
      const own = season?.day_of_week_min_nights?.[(stayWeekday(date) + 6) % 7] ?? -1
      return own === -1 ? season?.min_nights ?? null : own
    }
    const minimums = hostMinimums(days, date => seasonMinimum(date) ?? rules.min_nights)
    const own = new Set(minimums.flatMap(range => nights(range.from, range.to)))
    const stays: MigrationStay[] = held.filter(stay => HELD.includes(stay.status)).map(stay => {
      const channel = channelOf(stay.channelName)
      const code = channelCode(stay, channel)
      const own = existing.find(row => row.idempotency_key === keyFor(String(stay.id))) ?? (code ? existing.find(row => row.channel === channel && row.channel_booking_id === code) : undefined)
      const row: MigrationStay = { source_id: String(stay.id), guest_name: stay.guestName ?? '', check_in_date: stay.arrivalDate, check_out_date: stay.departureDate, channel, state: 'ready', issue: null, booking_id: own?.id ?? null, imported_source: own?.idempotency_key === keyFor(String(stay.id)) }
      if (own) {
        const issue = own.product_id !== home?.product_id ? 'Already in Blawby at another home'
          : own.status !== 'confirmed' ? `Already in Blawby, ${own.status}`
            : bookingDay(own.starts_at, own.timezone) !== stay.arrivalDate || bookingDay(own.ends_at, own.timezone) !== stay.departureDate ? 'Already in Blawby with other dates; change the stay to match Hostaway' : null
        row.state = issue ? 'needs_attention' : 'existing'; row.issue = issue; return row
      }
      const rent = home ? importedRent(stay, home.currency) : null
      const issue = !home ? 'Choose the Blawby home for this listing'
        : !channel ? `Blawby does not take ${stay.channelName} bookings`
          : channel !== 'direct' && !code ? 'Hostaway has no channel confirmation code for this booking'
            : !stay.guestName ? 'Hostaway has no guest name for this booking'
              : stay.totalPrice === null ? 'The export has no total for this booking'
              : rent?.monthly !== null && rent?.monthly !== undefined && (channel !== 'direct'
                || nights(stay.arrivalDate, stay.departureDate).length < 28
                || monthlyRateTotal({ check_in_date: stay.arrivalDate, check_out_date: stay.departureDate, monthly_rate_minor: rent.monthly }) !== Math.round(stay.totalPrice * 10 ** currencyFractionDigits(home.currency)))
                ? 'The monthly rent, dates, and total must agree for a direct lease'
              : rent?.paid && (channel !== 'direct' || rent.paid.paid_on > today(home.timezone) || rent.paid.amount_minor <= 0
                || (rent.paid.period_start && (!rent.monthly || !monthlyRatePeriods({ check_in_date: stay.arrivalDate, check_out_date: stay.departureDate,
                  monthly_rate_minor: rent.monthly }).some(period => period.period_start === rent.paid?.period_start))))
                ? 'Use a positive amount already received and a valid rent period for a direct lease'
              : Math.max(1, stay.adults ?? stay.numberOfGuests ?? 1) + (stay.children ?? 0) > home.max_guests ? `More guests than this home's ${home.max_guests}`
              : stay.currency !== home.currency ? `Priced in ${stay.currency ?? 'no currency'}; this home is in ${home.currency}`
                : csv && blockDates.some(date => date >= stay.arrivalDate && date < stay.departureDate) ? 'This stay overlaps a blocked date in the move'
                  : nights(stay.arrivalDate, stay.departureDate).some(date => nightAt.get(`${home.product_id} ${date}`)?.booked) ? 'Another stay already holds some of these nights in Blawby' : fieldIssue(env, stay, home)
      if (issue) { row.state = 'needs_attention'; row.issue = issue }
      return row
    })
    const blocks = home ? ranges(blockDates.filter(date => !nightAt.get(`${home.product_id} ${date}`)?.closed && !nightAt.get(`${home.product_id} ${date}`)?.booked).map(date => ({ date, value: true }))).map(({ from, to }) => ({ from, to })) : []
    // A date whose minimum is already set in Blawby, by an earlier move or the host, keeps it, and so does one in a season.
    const missingMinimums = home ? ranges(minimums.flatMap(range => nights(range.from, range.to).filter(date => nightAt.get(`${home.product_id} ${date}`)?.min_stay_arrival == null && nightAt.get(`${home.product_id} ${date}`)?.seasonal_rule_id == null)
      .map(date => ({ date, value: range.min_stay_arrival })))).map(({ value, ...range }) => ({ ...range, min_stay_arrival: value })) : []
    const missingSeasons = home ? ranges([...seasonOf].filter(([date]) => {
      const night = nightAt.get(`${home.product_id} ${date}`)
      return !own.has(date) && night?.seasonal_rule_id == null && night?.min_stay_arrival == null
    }).map(([date, season]) => ({ date, value: season }))).map(({ value, ...range }) => ({ ...range, source_id: String(value.id), name: value.input.name })) : []
    const current = home ? currentRules(home) : null
    const rulesPending = Boolean(home) && kept[id] !== true && (home!.min_nights !== rules.min_nights || !sameRules(calendarRules(home!, rules), home!.calendar_rules))
    return { listing_id: id, name: source.internalListingName || source.name, product_id: home?.product_id ?? null, matched_by_airbnb: Boolean(automatic) && home?.product_id === automatic,
      rules, current, minimums: missingMinimums, seasons: missingSeasons, blocks, stays, remaining: 0, reservations: held, closed: blockDates, rules_pending: rulesPending }
  })
  // One confirmation code is one booking, so two reservations that carry it cannot both be saved.
  const coded = Map.groupBy(listings.flatMap(listing => listing.stays.flatMap(stay => {
    const code = stay.state === 'ready' && channelCode(listing.reservations.find(source => String(source.id) === stay.source_id)!, stay.channel)
    return code ? [{ stay, key: `${stay.channel} ${code}` }] : []
  })), entry => entry.key)
  for (const same of coded.values()) if (same.length > 1) for (const { stay } of same) { stay.state = 'needs_attention'; stay.issue = 'Another reservation has the same confirmation code' }
  // Two exported reservations cannot hold the same night of one home, or of homes the host made share availability.
  if (csv) {
    const inventory = new Map(homes.map(home => [home.product_id, home.unit_id ? `unit:${home.unit_id}` : `home:${home.product_id}`]))
    const placed = listings.flatMap(listing => listing.product_id ? listing.stays.map(stay => ({ stay, key: inventory.get(listing.product_id!) })) : [])
      .filter(entry => entry.stay.state !== 'existing')
    // Every exported row that shares a night with another on its home or unit, whatever that row's own state.
    const clashing = placed.filter(({ stay, key }) => placed.some(other => other.stay !== stay && other.key === key
      && other.stay.check_in_date < stay.check_out_date && other.stay.check_out_date > stay.check_in_date))
    for (const { stay } of clashing) if (stay.state === 'ready') { stay.state = 'needs_attention'; stay.issue = 'Two exported reservations occupy the same home or unit on these nights' }
  }
  for (const listing of listings) {
    listing.remaining = listing.product_id ? Number(listing.rules_pending) + listing.minimums.length + listing.seasons.length + listing.blocks.length + listing.stays.filter(stay => stay.state === 'ready').length : 0
  }
  return { homes, listings, seasonalRules, source: { providerListings, reservations, calendars, seasonalRules: hostawayRules, seasons } }
}
function readMigrationBlocks(value: unknown, homes: StayHome[], from: string, to: string): Array<MigrationRange & { product_id: string }> {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) return fail(422, 'MIGRATION_BLOCKS_INVALID', 'Choose valid blocked dates')
  return value.map(block => {
    if (!block || typeof block !== 'object' || !homes.some(home => home.product_id === block.product_id)
      || !isValidCalendarDate(block.from) || !isValidCalendarDate(block.to) || block.from < from || block.to > to || block.from >= block.to) {
      return fail(422, 'MIGRATION_BLOCKS_INVALID', 'Choose valid blocked dates')
    }
    return { product_id: block.product_id, from: block.from, to: block.to }
  })
}
function requireOwnHomes(planned: Plan) {
  const matched = planned.listings.flatMap(listing => listing.product_id ? [listing.product_id] : [])
  if (new Set(matched).size !== matched.length) fail(422, 'MIGRATION_HOME_SHARED', 'Two Hostaway listings are matched to the same Blawby home; give each its own home')
}

/** The rules an import still has to name: none until a listing has its home. */
const unsavedSeasons = ({ seasonalRules, listings }: Pick<Plan, 'seasonalRules' | 'listings'>) => listings.some(listing => listing.product_id) ? seasonalRules.filter(rule => rule.holds && !rule.saved_id) : []
function preview({ homes, listings, seasonalRules }: Plan): MigrationPreview {
  return {
    homes: homes.map(home => ({ product_id: home.product_id, name: home.internal_name, channel_connected: home.channel?.status === 'connected' })),
    listings: listings.map(({ reservations: _reservations, closed: _closed, rules_pending: _pending, ...listing }) => listing),
    seasonal_rules: seasonalRules.map(rule => ({ source_id: String(rule.id), name: rule.input.name, saved: Boolean(rule.saved_id), partial: rule.partial })),
    remaining: unsavedSeasons({ seasonalRules, listings }).length + listings.reduce((sum, listing) => sum + listing.remaining, 0),
  }
}

export async function previewStayMigration(db: DbClient, env: MigrationEnv, access: StayAccess, body: unknown, draft?: ExportDraft): Promise<MigrationPreview> {
  return preview(await plan(db, env, access, body, draft))
}

/** Writes up to WRITES_PER_CALL of what the homes still lack, then answers the preview as it now stands. */
export async function importStayMigration(db: DbClient, env: MigrationEnv, access: StayAccess, body: unknown, draft?: ExportDraft): Promise<MigrationPreview> {
  const planned = await plan(db, env, access, body, draft)
  requireOwnHomes(planned)
  if (body && typeof body === 'object' && 'csv' in body && planned.listings.some(listing => !listing.product_id || listing.stays.some(stay => stay.state === 'needs_attention'))) {
    return fail(409, 'MIGRATION_NEEDS_ATTENTION', 'Resolve migration issues before importing')
  }
  let writes = 0
  const seasonIds = new Map(planned.seasonalRules.flatMap(rule => rule.saved_id ? [[String(rule.id), rule.saved_id]] : []))
  for (const { id, input } of unsavedSeasons(planned).slice(0, WRITES_PER_CALL)) {
    seasonIds.set(String(id), (await saveSeasonalRule(db, env, access, input, null, keyFor(String(id)))).seasonal_rule.id)
    writes++
  }
  for (const listing of planned.listings) {
    if (!listing.product_id || writes >= WRITES_PER_CALL) continue
    const home = planned.homes.find(home => home.product_id === listing.product_id)!
    if (listing.rules_pending) {
      await updateStayHome(env, db, access, home.product_id, { min_nights: listing.rules.min_nights, calendar_rules: calendarRules(home, listing.rules) }, 'en')
      writes++
    }
    const nightWrites = [
      ...listing.blocks.map(range => ({ product_id: home.product_id, ...range, closed: true })),
      ...listing.seasons.flatMap(({ source_id, name: _name, ...range }) => seasonIds.has(source_id) ? [{ product_id: home.product_id, ...range, seasonal_rule_id: seasonIds.get(source_id) }] : []),
      ...listing.minimums.map(({ min_stay_arrival, ...range }) => ({ product_id: home.product_id, ...range, min_stay_arrival })),
    ].slice(0, Math.max(0, WRITES_PER_CALL - writes))
    if (nightWrites.length) { await setStayNightsAtHomes(db, env, access, nightWrites); writes += nightWrites.length }
    for (const stay of listing.stays.filter(stay => stay.state === 'ready')) {
      if (writes >= WRITES_PER_CALL) break
      const source = listing.reservations.find(reservation => String(reservation.id) === stay.source_id)!
      const rent = importedRent(source, home.currency)
      const code = channelCode(source, stay.channel)
      await createStay(db, env, access, {
        ...stayInput(source, home), product_id: home.product_id, idempotency_key: keyFor(stay.source_id), ...(rent.paid ? { payment: rent.paid } : {}),
      }, { imported: { source: 'hostaway', source_id: stay.source_id, channel: stay.channel!, channel_booking_id: code, rent_due_day: rent.rent_due_day } })
      writes++
    }
  }
  return preview(writes ? await plan(db, env, access, body, undefined, planned.source) : planned)
}

/** Check the selected homes in one read, then verify their occupied dates with Airbnb. The guide checks every matched home. */
export async function verifyStayMigration(db: DbClient, env: MigrationEnv, access: StayAccess, body: unknown, draft?: ExportDraft): Promise<MigrationVerification> {
  const requested = body !== null && typeof body === 'object' ? (body as { product_ids?: unknown }).product_ids : undefined
  if ((!draft || requested !== undefined) && (!Array.isArray(requested) || !requested.length || requested.length > 5 || requested.some(id => typeof id !== 'string'))) fail(422, 'MIGRATION_VERIFY_SCOPE', 'Choose between one and five homes to check')
  const planned = await plan(db, env, access, body, draft)
  requireOwnHomes(planned)
  if (draft && (planned.listings.length === 0 || planned.listings.some(listing => !listing.product_id || listing.remaining || listing.stays.some(stay => stay.state === 'needs_attention')))) {
    fail(409, 'MIGRATION_NEEDS_ATTENTION', 'Review the migration before checking the calendars')
  }
  const productIds = requested === undefined ? planned.listings.map(listing => listing.product_id!) : [...new Set(requested as string[])]
  const selection = productIds.map(productId => {
    const listing = planned.listings.find(listing => listing.product_id === productId)
    const home = planned.homes.find(home => home.product_id === productId)
    if (!listing || !home) return fail(422, 'MIGRATION_VERIFY_SCOPE', 'Check only homes matched to a Hostaway listing')
    const from = today(home.timezone)
    // The nights Blawby now holds for Hostaway: its blocked dates and the stays this move brought or found.
    const moved = new Set(listing.stays.filter(stay => stay.state === 'existing').map(stay => stay.source_id))
    const dates = [...new Set([...listing.closed,
      ...listing.reservations.filter(stay => moved.has(String(stay.id))).flatMap(stay => nights(stay.arrivalDate < from ? from : stay.arrivalDate, stay.departureDate))])].sort()
    return { home, listing, dates }
  })
  const checks = await verifyStayCalendarsOccupancy(db, env, access, selection)
  return { homes: selection.map(({ home, listing }, index) => {
    const live = checks[index]!
    const mismatches = [...live.mismatches, ...listing.remaining ? [`${listing.remaining} changes from Hostaway are not saved yet`] : []]
    return { product_id: home.product_id, name: home.internal_name, state: mismatches.length && live.state === 'verified' ? 'needs_attention' : live.state, mismatches, checked_dates: live.checked_dates, unverified_dates: live.unverified_dates, detail: live.detail }
  }) }
}
