import type { StayChannel } from '~/shared/stay-channels'
import { z } from 'zod'
import { HTTPError } from 'nitro'
import { ChannexDataError, object, resource, string, type JsonRecord, type Resource } from './data'

/**
 * The Channex API, as Blawby calls it: one key per account, JSON:API bodies,
 * and no wildcard passthrough. A call that fails throws a ChannexError.
 */

export interface ChannexEnv {
  CHANNEX_BASE_URL?: string
  CHANNEX_API_KEY?: string
}

/**
 * A Channex call that failed, answered as Blawby's coded error: 502 for a
 * provider failure, 500 when Blawby is not configured to call Channex.
 * `providerStatus` is Channex's own status (or the one Blawby assigned a
 * failure it detected); `data.provider_status` carries it to the caller.
 */
export class ChannexError extends HTTPError<{ code: string; field: string; resource?: string; provider_status: number }> {
  readonly providerStatus: number
  readonly provider?: { code?: string; message?: string }
  declare readonly data: { code: string; field: string; resource?: string; provider_status: number }
  constructor(message: string, providerStatus: number, context?: { code: string; field: string; resource?: string }, provider?: ChannexError['provider']) {
    const coded = context ?? { code: 'CHANNEX_REQUEST_FAILED', field: 'provider_response' }
    super({ status: coded.code === 'CHANNEX_NOT_CONFIGURED' ? 500 : 502, message, data: { ...coded, provider_status: providerStatus } })
    this.providerStatus = providerStatus
    this.provider = provider
  }
}

const MAX_RESPONSE_BYTES = 10_000_000
/** How many times a call Channex answered 429 is made again, and the longest wait before each. */
export const CHANNEX_RATE_LIMIT_RETRIES = 2
export const CHANNEX_RATE_LIMIT_MAX_WAIT_MS = 5_000

const errorResponse = z.object({ errors: z.object({
  code: z.string().optional(),
  title: z.string().trim().optional(),
  details: z.unknown().optional(),
}) })
const errorFields = z.record(z.string(), z.union([z.string(), z.array(z.string())]))

/**
 * The wait Channex asked for on a 429, in milliseconds: its `Retry-After`
 * header, else the body's `errors.details.retry_after` (seconds), else one
 * second. A wait longer than CHANNEX_RATE_LIMIT_MAX_WAIT_MS is returned as
 * it is, and channexRequest does not wait it out.
 */
export function channexRetryAfterMs(response: Response, text: string): number {
  const fromHeader = Number(response.headers.get('retry-after'))
  let seconds = Number.isFinite(fromHeader) && response.headers.has('retry-after') ? fromHeader : Number.NaN
  if (!Number.isFinite(seconds)) {
    try {
      const parsed = JSON.parse(text) as { errors?: { details?: { retry_after?: unknown } } }
      const value = parsed?.errors?.details?.retry_after
      if (typeof value === 'number') seconds = value
    } catch {
      // A 429 without a JSON body falls back to the default wait.
    }
  }
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 1
  return Math.ceil(seconds * 1000)
}

/**
 * One Channex call. A 429 means Channex refused the call without acting on it,
 * so it is made again after the short wait Channex asked for, up to
 * CHANNEX_RATE_LIMIT_RETRIES times. A longer wait (an ARI window, which
 * ari.ts queues on its own) and any other failure throw at once.
 */
export async function channexRequest(env: ChannexEnv, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', body?: JsonRecord, wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))): Promise<JsonRecord> {
  const baseUrl = env.CHANNEX_BASE_URL?.trim().replace(/\/$/, '')
  const apiKey = env.CHANNEX_API_KEY?.trim()
  if (!baseUrl || !apiKey) throw new ChannexError('CHANNEX_BASE_URL and CHANNEX_API_KEY are required', 500, { code: 'CHANNEX_NOT_CONFIGURED', field: 'CHANNEX_API_KEY' })
  const label = `${method} ${path.split('?')[0]}`
  let response: Response
  let text: string
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'user-api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      })
      const length = Number(response.headers.get('content-length'))
      if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new ChannexError(`Channex's answer to ${label} exceeds 10 MB`, 502)
      text = await response.text()
    } catch (error) {
      if (error instanceof ChannexError) throw error
      throw new ChannexError(`Channex could not be reached for ${label}: ${error instanceof Error ? error.message : String(error)}`, 502)
    }
    if (response.status !== 429 || attempt >= CHANNEX_RATE_LIMIT_RETRIES) break
    const delay = channexRetryAfterMs(response, text)
    if (delay > CHANNEX_RATE_LIMIT_MAX_WAIT_MS) break
    await wait(delay)
  }
  if (text.length > MAX_RESPONSE_BYTES) throw new ChannexError(`Channex's answer to ${label} exceeds 10 MB`, 502)
  if (!response.ok) {
    const message = `Channex answered ${response.status} to ${label}: ${text.slice(0, 500)}`
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      throw new ChannexError(message, response.status, undefined, {})
    }
    const provider = errorResponse.safeParse(body)
    if (!provider.success) throw new ChannexError(message, response.status, undefined, {})
    const { code, title, details } = provider.data.errors
    const parsed = errorFields.safeParse(details)
    const fields = Object.entries(parsed.data ?? {}).map(([field, reasons]) =>
      `${field.replaceAll('_', ' ')}: ${[reasons].flat().join(', ')}`)
    throw new ChannexError(message, response.status, undefined, {
      code, message: [title, ...fields].filter(Boolean).join(' · ') || undefined,
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new ChannexError(`Channex answered ${label} without JSON: ${error instanceof Error ? error.message : String(error)}`, 502)
  }
  return provided(() => object(parsed, `Channex response to ${label}`))
}

/** A provider shape error becomes a 502. */
function provided<T>(read: () => T, context: { field: string; resource?: string } = { field: 'response' }): T {
  try {
    return read()
  } catch (error) {
    if (error instanceof ChannexDataError) throw new ChannexError(`Channex returned an invalid response: ${error.message}`, 502, { code: 'INVALID_PROVIDER_RESPONSE', ...context })
    throw error
  }
}

export function channelInventory(channel: Resource) {
  return provided(() => {
    const attributes = channel.attributes
    if (!Array.isArray(attributes.properties) || !Array.isArray(attributes.rate_plans) || typeof attributes.is_active !== 'boolean') {
      throw new ChannexDataError('Channel has invalid properties, rate mappings or activation state')
    }
    return {
      properties: attributes.properties.map(id => string(id, 'Channel property ID')),
      ratePlans: attributes.rate_plans.map((value) => {
        const mapping = object(value, 'Channel rate mapping')
        string(mapping.id, 'Channel rate mapping ID')
        string(mapping.rate_plan_id, 'Channel rate plan ID')
        return mapping
      }),
      active: attributes.is_active,
    }
  }, { field: 'attributes', resource: 'channel' })
}

export async function channexGet(env: ChannexEnv, path: string, type: string): Promise<Resource> {
  const body = await channexRequest(env, path)
  return provided(() => resource(body.data, type), { field: 'data', resource: type })
}

export async function channexCreate(env: ChannexEnv, path: string, body: JsonRecord, type: string): Promise<Resource> {
  const result = await channexRequest(env, path, 'POST', body)
  return provided(() => resource(result.data, type), { field: 'data', resource: type })
}

/** Every page of a collection, by Channex's `meta.total`. */
export async function channexList(env: ChannexEnv, path: string, type: string, filter: Record<string, string> = {}): Promise<Resource[]> {
  const rows: Resource[] = []
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({ ...filter, 'pagination[page]': String(page), 'pagination[limit]': '100' })
    const body = await channexRequest(env, `${path}?${query}`)
    if (!Array.isArray(body.data)) throw new ChannexError(`Channex returned no list for ${path}`, 502, { code: 'INVALID_PROVIDER_RESPONSE', field: 'data', resource: type })
    rows.push(...body.data.map(row => provided(() => resource(row, type), { field: 'data', resource: type })))
    // The Applications API documents an unpaginated collection with no meta.
    if (path === '/applications/installed') return rows
    const meta = provided(() => object(body.meta, 'pagination meta'), { field: 'meta', resource: type })
    if (typeof meta.total !== 'number' || !Number.isInteger(meta.total) || meta.total < 0) throw new ChannexError(`Channex returned no total for ${path}`, 502, { code: 'INVALID_PROVIDER_RESPONSE', field: 'meta.total', resource: type })
    if (rows.length >= meta.total) return rows
    if (body.data.length === 0) throw new ChannexError(`Channex returned an empty page before the total for ${path}`, 502, { code: 'INVALID_PROVIDER_RESPONSE', field: 'data', resource: type })
  }
}

export const VRBO_CHANNEL = 'VRBO'
/** The Channex channel adapters Blawby takes bookings from, by the booking channel each is (shared/stay-channels). */
export const CHANNEX_ADAPTERS = { AirBNB: 'airbnb', VRBO: 'vrbo', BookingCom: 'booking_com' } as const satisfies Record<string, StayChannel>
export const VRBO_IFRAME_CHANNEL = 'VRB'

export async function propertyChannels(env: ChannexEnv, propertyId: string, channelCode?: string) {
  const channels = await channexList(env, '/channels', 'channel', {
    'filter[property_id]': propertyId,
    ...(channelCode ? { 'filter[channel]': channelCode } : {}),
  })
  return channels.filter(channel => channelCode === undefined || channel.attributes.channel === channelCode)
    .map(channel => ({ ...channel, ...channelInventory(channel) }))
    .filter(channel => channel.properties.includes(propertyId))
}

export function mapsActiveRate(channel: ReturnType<typeof channelInventory>, ratePlanId: string): boolean {
  return channel.active && channel.ratePlans.some(mapping => mapping.rate_plan_id === ratePlanId)
}
