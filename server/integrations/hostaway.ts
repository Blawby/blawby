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
  airbnbOfficialListingIdStr?: string | null
  airbnbListingUrl?: string | null
  listingMinNightSettings?: { minNights: number; isGapNightsEnabled: number; startGapNightsTill: number | null } | null
}

export interface HostawayCalendarDay {
  date: string
  status: string
  reason: string | null
  minimumStay: number | null
  note: string | null
  isDisabledForMinNightAutoOverride?: number | null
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
    async listings(): Promise<HostawayListing[]> {
      const ids: number[] = []
      for (let offset = 0; ; offset += 100) {
        const page = await get<Array<{ id: number }>>(`/listings?limit=100&offset=${offset}`)
        ids.push(...page.map(listing => listing.id))
        if (page.length < 100) break
      }
      // Minimum-night and gap settings come only with a single listing.
      return paced(ids, id => get<HostawayListing>(`/listings/${id}?includeResources=1`))
    },
    async calendar(listingId: number, from: string, to: string): Promise<HostawayCalendarDay[]> {
      const days = await get<HostawayCalendarDay[] | Record<string, HostawayCalendarDay>>(`/listings/${listingId}/calendar?startDate=${from}&endDate=${to}`)
      return Object.values(days).filter(day => day.date >= from && day.date <= to)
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
