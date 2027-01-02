import { parse } from 'csv-parse/browser/esm/sync'
import { isValidCalendarDate } from '~/shared/calendar-date'
import { MAX_STAY_NIGHTS, type StayPaymentMethod } from '~/shared/bookings'
import { HTTPError } from 'nitro'

/**
 * Hostaway's public API (https://api.hostaway.com/documentation): a host's
 * account ID and API secret, from Settings → Hostaway API, buy a bearer token.
 * Blawby keeps neither; each read asks for its own token.
 */
const BASE = 'https://api.hostaway.com/v1'

export interface HostawayCredentials { account_id: string; client_secret: string }

export interface HostawayListing {
  id: number
  name: string
  internalListingName: string | null
  minNights: number
  weeklyDiscount: number | string | null
  monthlyDiscount: number | string | null
  airbnbListingUrl: string | null
  /** The advance notice Hostaway sends Airbnb, in hours. */
  airbnbBookingLeadTime: number | null
}

/** One day of a listing's calendar: `available`, `reserved` or `blocked`. */
export interface HostawayCalendarDay {
  date: string
  status: string
  minimumStay: number | null
}

export interface HostawayReservation {
  id: number
  listingMapId: number
  channelName: string
  status: string
  arrivalDate: string
  departureDate: string
  guestName: string | null
  guestEmail: string | null
  phone: string | null
  adults: number | null
  children: number | null
  infants: number | null
  numberOfGuests: number | null
  totalPrice: number | null
  currency: string | null
  confirmationCode: string | null
  channelReservationId: string | null
  hostNote: string | null
}

function refused(message: string, status = 502): never {
  throw new HTTPError({ statusCode: status, message, data: { code: status === 401 ? 'HOSTAWAY_CREDENTIALS_REFUSED' : 'HOSTAWAY_READ_FAILED' } })
}

export function readHostawayCredentials(value: unknown): HostawayCredentials {
  const body = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  const account = typeof body.account_id === 'string' ? body.account_id.trim() : ''
  const secret = typeof body.client_secret === 'string' ? body.client_secret.trim() : ''
  if (!/^\d{1,12}$/.test(account) || !secret || secret.length > 500) {
    throw new HTTPError({ statusCode: 422, message: 'Enter your Hostaway account ID and API secret from Settings → Hostaway API', data: { code: 'HOSTAWAY_CREDENTIALS_REQUIRED' } })
  }
  return { account_id: account, client_secret: secret }
}

type Weekday = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday'
const WEEKDAYS: readonly Weekday[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
/** Its weekday lists arrive as text such as "['Monday']", and its price rules in a form Hostaway does not document. */
export type HostawaySeasonalRule = { id: number; title: string; closedForCheckin: string | null; closedForCheckout: string | null; minNightsUnspecified: number | null; maxNightsUnspecified: number | null; pricingRules: string | null }
  & Record<`minNights${Weekday}` | `maxNights${Weekday}`, number | null>
export interface HostawaySeason { from: string; to: string; seasonalRule: { id: number } }

/** A Hostaway seasonal rule as Blawby's, and whether it holds a price or maximums by day that do not carry over. */
export function hostawaySeasonalRule(rule: HostawaySeasonalRule) {
  const closed = (days: string | null) => WEEKDAYS.flatMap((day, index) => days?.includes(day) ? [(index + 1) % 7] : [])
  const byDay = WEEKDAYS.map(day => rule[`minNights${day}`] || -1)
  const input = { name: rule.title.trim().slice(0, 100), min_nights: rule.minNightsUnspecified || null, day_of_week_min_nights: byDay.some(nights => nights !== -1) ? byDay : null, max_nights: rule.maxNightsUnspecified || null,
    restricted_checkin_weekdays: closed(rule.closedForCheckin), restricted_checkout_weekdays: closed(rule.closedForCheckout) }
  const priced = Boolean(rule.pricingRules && !/^[[\]{}\s]*$/.test(rule.pricingRules))
  return { id: rule.id, input, partial: priced || WEEKDAYS.some(day => rule[`maxNights${day}`]),
    holds: input.min_nights !== null || input.day_of_week_min_nights !== null || input.max_nights !== null || input.restricted_checkin_weekdays.length > 0 || input.restricted_checkout_weekdays.length > 0 }
}

async function token(credentials: HostawayCredentials): Promise<string> {
  const response = await fetch(`${BASE}/accessTokens`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: credentials.account_id, client_secret: credentials.client_secret, scope: 'general' }),
  })
  if (response.status === 401 || response.status === 403) refused('Hostaway refused this account ID and API secret', 401)
  if (!response.ok) refused(`Hostaway answered ${response.status} when signing in`)
  const body = await response.json() as { access_token?: unknown }
  if (typeof body.access_token !== 'string') refused('Hostaway returned no access token')
  // Hostaway: a new token is valid one second after it is issued.
  await new Promise(resolve => setTimeout(resolve, 1000))
  return body.access_token
}

/** Hostaway allows 200 requests per account in any 10 seconds: reads go in groups that stay under it. */
const PER_WINDOW = 90
async function paced<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let start = 0; start < items.length; start += PER_WINDOW) {
    if (start) await new Promise(resolve => setTimeout(resolve, 10_000))
    out.push(...await Promise.all(items.slice(start, start + PER_WINDOW).map(read)))
  }
  return out
}

/** A signed-in reader of one Hostaway account. */
export async function hostawayAccount(credentials: HostawayCredentials) {
  const bearer = await token(credentials)
  const get = async <T>(path: string): Promise<T> => {
    const response = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${bearer}` } })
    if (!response.ok) refused(`Hostaway answered ${response.status} for ${path.split('?')[0]}`)
    const body = await response.json() as { status?: unknown; result?: unknown }
    if (body.status !== 'success') refused(`Hostaway did not return ${path.split('?')[0]}`)
    return body.result as T
  }
  return {
    paced,
    async seasonalRules(): Promise<HostawaySeasonalRule[]> {
      const all: HostawaySeasonalRule[] = []
      for (let offset = 0; ; offset += 100) {
        const page = await get<HostawaySeasonalRule[]>(`/seasonalRules?limit=100&offset=${offset}`)
        all.push(...page)
        if (page.length < 100) break
      }
      return all
    },
    /** The dates a listing's seasonal rules are on, each run naming its rule. */
    async seasons(listingId: number, from: string, to: string): Promise<HostawaySeason[]> {
      return get<HostawaySeason[]>(`/seasonalRules/intervals?listingMapId=${listingId}&startDate=${from}&endDate=${to}`)
    },
    async listings(): Promise<HostawayListing[]> {
      const all: HostawayListing[] = []
      for (let offset = 0; ; offset += 100) {
        const page = await get<HostawayListing[]>(`/listings?limit=100&offset=${offset}`)
        all.push(...page)
        if (page.length < 100) break
      }
      return all
    },
    async calendar(listingId: number, from: string, to: string): Promise<HostawayCalendarDay[]> {
      return get<HostawayCalendarDay[]>(`/listings/${listingId}/calendar?startDate=${from}&endDate=${to}`)
    },
    /** Every reservation that has not yet ended. */
    async reservations(from: string): Promise<HostawayReservation[]> {
      const all: HostawayReservation[] = []
      for (let offset = 0; ; offset += 100) {
        const page = await get<HostawayReservation[]>(`/reservations?limit=100&offset=${offset}&departureStartDate=${from}`)
        all.push(...page)
        if (page.length < 100) break
      }
      return all
    },
  }
}

const EXPORT_FIELDS = {
  id: ['reservationid', 'hostawayreservationid', 'leaseid', 'id'],
  listingMapId: ['listingid', 'listingmapid', 'hostawaylistingid', 'listingname', 'listing', 'property', 'unit'],
  guestName: ['guestname', 'guestfullname', 'tenantname', 'name'],
  arrivalDate: ['arrivaldate', 'checkin', 'checkindate', 'leasestart', 'leasestartdate'],
  departureDate: ['departuredate', 'checkout', 'checkoutdate', 'leaseend', 'leaseenddate'],
  channelName: ['channelname', 'channel', 'sourcechannel'],
  status: ['status', 'reservationstatus'],
  totalPrice: ['totalprice', 'total', 'reservationtotal'],
  currency: ['currency'],
  adults: ['adults', 'numberofadults'],
  children: ['children', 'numberofchildren'],
  infants: ['infants', 'numberofinfants'],
  confirmationCode: ['confirmationcode', 'confirmationnumber'],
  channelReservationId: ['channelreservationid', 'channelbookingid'],
  guestEmail: ['guestemail', 'tenantemail', 'email'],
  phone: ['guestphone', 'phonenumber', 'phone'],
  hostNote: ['notes', 'hostnote', 'hostnotes'],
  monthlyRate: ['monthlyrent', 'monthlyrate'],
  paidAmount: ['paidamount', 'amountalreadypaid'],
  paidDate: ['paiddate', 'paidon', 'paymentdate'],
  paidPeriod: ['paidperiod', 'periodstart', 'rentperiodstart'],
  rentDueDay: ['rentdueday', 'duedayofthemonth'],
} satisfies Partial<Record<keyof ExportReservation, string[]>>

export const HOSTAWAY_EXPORT_REQUIRED = ['id', 'listingMapId', 'guestName', 'arrivalDate', 'departureDate', 'channelName', 'status', 'totalPrice', 'currency', 'adults'] as const
export const HOSTAWAY_EXPORT_MAX_BYTES = 1_000_000
export type HostawayExportField = keyof typeof EXPORT_FIELDS
export type ExportReservation = Omit<HostawayReservation, 'id' | 'listingMapId'> & { id: string; listingMapId: string; monthlyRate?: number; paidAmount?: number; paidDate?: string; paidMethod?: StayPaymentMethod; paidPeriod?: string; rentDueDay?: number }

const normalizedHeader = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

function invalidExport(code: string, message: string): never {
  throw new HTTPError({ statusCode: 422, message, data: { code } })
}

export function readHostawayExport(csv: unknown) {
  if (typeof csv !== 'string' || !csv.trim() || new TextEncoder().encode(csv).length > HOSTAWAY_EXPORT_MAX_BYTES) return invalidExport('HOSTAWAY_EXPORT_INVALID', 'Invalid Hostaway export')
  let records: string[][]
  try {
    records = parse(csv, { bom: true, trim: true, skip_empty_lines: true, max_record_size: HOSTAWAY_EXPORT_MAX_BYTES })
  } catch (cause) {
    throw new HTTPError({ statusCode: 422, message: 'Invalid Hostaway CSV', data: { code: 'HOSTAWAY_EXPORT_INVALID' }, cause })
  }
  const [headers, ...rows] = records
  if (!headers?.length || headers.some(header => !header) || new Set(headers).size !== headers.length || !rows.length || rows.length > 500) return invalidExport('HOSTAWAY_EXPORT_INVALID', 'Invalid Hostaway export header or row count')
  const suggested = Object.fromEntries(Object.entries(EXPORT_FIELDS).map(([key, aliases]) => [key, headers.find(header => aliases.includes(normalizedHeader(header))) ?? '']))
  return { headers, rows, suggested }
}

export function hostawayExportReservations({ headers, rows }: ReturnType<typeof readHostawayExport>, selections: unknown, dateFormat: unknown, decimalFormat: unknown): ExportReservation[] {
  const columns = selections && typeof selections === 'object' ? selections as Record<string, unknown> : {}
  const selected = Object.fromEntries(Object.keys(EXPORT_FIELDS).map(field => [field, typeof columns[field] === 'string' ? headers.indexOf(columns[field]) : -1]))
  if (HOSTAWAY_EXPORT_REQUIRED.some(field => selected[field] === -1)) return invalidExport('HOSTAWAY_EXPORT_COLUMNS', 'Match all required Hostaway export columns')
  const chosen = Object.values(selected).filter(index => index >= 0)
  if (new Set(chosen).size !== chosen.length) return invalidExport('HOSTAWAY_EXPORT_COLUMNS', 'Choose a different column for each field')
  if (dateFormat !== 'iso' && dateFormat !== 'mdy' && dateFormat !== 'dmy' || decimalFormat !== 'dot' && decimalFormat !== 'comma') return invalidExport('HOSTAWAY_EXPORT_COLUMNS', 'Choose the formats in the Hostaway export')
  const date = (value: string) => {
    const parts = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(value)
    const iso = dateFormat === 'iso' ? value : parts ? `${parts[3]}-${parts[dateFormat === 'mdy' ? 1 : 2]!.padStart(2, '0')}-${parts[dateFormat === 'mdy' ? 2 : 1]!.padStart(2, '0')}` : ''
    if (!isValidCalendarDate(iso)) return invalidExport('HOSTAWAY_EXPORT_ROWS', 'Invalid date in Hostaway export')
    return iso
  }
  const numeric = (value: string) => {
    if (!value) return null
    const text = decimalFormat === 'dot' ? value.replaceAll(',', '') : value.replaceAll('.', '').replace(',', '.')
    return /^\d+(\.\d+)?$/.test(text) && Number.isFinite(Number(text)) ? Number(text) : null
  }
  const people = (value: string, optional = false) => {
    if (!value && optional) return null
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return invalidExport('HOSTAWAY_EXPORT_ROWS', 'Invalid guest count in Hostaway export')
    return Number(value)
  }
  const ids = new Set<string>()
  return rows.flatMap(row => {
    const cell = (field: HostawayExportField) => row[selected[field]!] ?? ''
    const id = cell('id'), listingMapId = cell('listingMapId')
    const status = normalizedHeader(cell('status'))
    if (!id || !listingMapId || ids.has(id)) return invalidExport('HOSTAWAY_EXPORT_ROWS', 'Missing or duplicate Hostaway reservation ID or listing')
    ids.add(id)
    if (['cancelled', 'canceled', 'inquiry', 'inquiries', 'declined'].includes(status)) return []
    if (!['new', 'confirmed', 'modified', 'ownerstay'].includes(status)) return invalidExport('HOSTAWAY_EXPORT_ROWS', 'Unknown reservation status in Hostaway export')
    const arrivalDate = date(cell('arrivalDate')), departureDate = date(cell('departureDate'))
    if (arrivalDate >= departureDate || Date.parse(departureDate) - Date.parse(arrivalDate) > MAX_STAY_NIGHTS * 86_400_000) return invalidExport('HOSTAWAY_EXPORT_ROWS', 'Invalid stay length in Hostaway export')
    const monthlyRate = numeric(cell('monthlyRate'))
    const paidAmount = numeric(cell('paidAmount'))
    const paidPeriod = cell('paidPeriod') ? date(cell('paidPeriod')) : undefined
    const rentDueDay = people(cell('rentDueDay'), true)
    if ((rentDueDay !== null && (!monthlyRate || rentDueDay < 1 || rentDueDay > 31)) || (paidPeriod && (!paidAmount || !monthlyRate))) {
      return invalidExport('HOSTAWAY_EXPORT_ROWS', 'A rent due day or named receipt period requires monthly rent. A named period also requires a receipt.')
    }
    if ((cell('monthlyRate') && (!monthlyRate || monthlyRate <= 0))
      || (cell('paidAmount') && paidAmount === null) || (paidAmount && !cell('paidDate'))) {
      return invalidExport('HOSTAWAY_EXPORT_ROWS', 'Provide a positive monthly rent and a payment date for any amount already received.')
    }
    const owner = status === 'ownerstay'
    return [{ id, listingMapId, status: owner ? 'ownerStay' : status === 'confirmed' ? 'new' : status, arrivalDate, departureDate,
      guestName: cell('guestName') || null, channelName: cell('channelName'), totalPrice: numeric(cell('totalPrice')), currency: cell('currency').toUpperCase() || null,
      adults: owner ? null : people(cell('adults')), children: people(cell('children'), true), infants: people(cell('infants'), true), numberOfGuests: null,
      confirmationCode: cell('confirmationCode') || null, channelReservationId: cell('channelReservationId') || null,
      guestEmail: cell('guestEmail') || null, phone: cell('phone') || null, hostNote: cell('hostNote') || null,
      ...(monthlyRate ? { monthlyRate } : {}), ...(paidAmount ? { paidAmount, paidDate: date(cell('paidDate')), ...(paidPeriod ? { paidPeriod } : {}) } : {}), ...(rentDueDay ? { rentDueDay } : {}) }]
  })
}
