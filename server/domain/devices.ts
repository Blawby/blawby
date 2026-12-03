import { HTTPError, type H3Event } from 'nitro'
import { execute, queryAll, type DbClient } from '~/server/db'
import { cloudflareEnv } from '~/server/utils/api-response'
import { createAuth } from '~/server/utils/auth'

/**
 * Devices belong to the actual Better Auth session, independently of its
 * organizations. The app presents its bearer session; the dashboard its cookie.
 */
export async function requireDeviceSession(event: H3Event) {
  const env = cloudflareEnv(event)
  if (!env.DB) {
    throw new HTTPError({ statusCode: 503, message: 'Database is not available', data: { code: 'DATABASE_UNAVAILABLE', field: 'DB' } })
  }
  const session = await createAuth(env).api.getSession({
    headers: event.req.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  })
  if (!session) {
    throw new HTTPError({ statusCode: 401, message: 'A current session is required to register a device', data: { code: 'UNAUTHORIZED', field: 'session' } })
  }
  if (session.session.impersonatedBy) {
    throw new HTTPError({ statusCode: 403, message: 'Device registration is unavailable during impersonation', data: { code: 'FORBIDDEN' } })
  }
  return { db: env.DB, userId: session.user.id, sessionId: session.session.id }
}

function apnsToken(value: unknown): string {
  // Apple device tokens have variable byte lengths; validate hexadecimal bytes rather than one fixed size.
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(value)) {
    throw new HTTPError({ statusCode: 422, message: 'token must contain hexadecimal bytes', data: { code: 'INVALID_DEVICE_TOKEN', field: 'token' } })
  }
  return value.toLowerCase()
}

function deviceEnvironment(value: unknown): 'sandbox' | 'production' {
  if (value !== 'sandbox' && value !== 'production') {
    throw new HTTPError({ statusCode: 422, message: 'environment must be sandbox or production', data: { code: 'INVALID_DEVICE_ENVIRONMENT', field: 'environment' } })
  }
  return value
}

/**
 * The push services browsers subscribe through: Chrome, Edge, Firefox and Safari
 * (FCM, WNS, Mozilla autopush, Apple). The server POSTs to a registered
 * endpoint, so anything else is refused rather than becoming a destination.
 */
const PUSH_SERVICE_HOSTS = ['fcm.googleapis.com', 'notify.windows.com', 'push.services.mozilla.com', 'push.apple.com']

function subscriptionEndpoint(value: unknown): string {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null
  if (!url || url.protocol !== 'https:' || !PUSH_SERVICE_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
    throw new HTTPError({ statusCode: 422, message: 'endpoint must be a browser push service\'s https URL', data: { code: 'INVALID_PUSH_ENDPOINT', field: 'endpoint' } })
  }
  return url.href
}

function subscriptionKey(value: unknown, field: 'p256dh' | 'auth'): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) {
    throw new HTTPError({ statusCode: 422, message: `${field} must be the subscription's base64url key`, data: { code: 'INVALID_PUSH_KEY', field } })
  }
  return value
}

type DeviceRegistration =
  | { kind: 'apns'; token: unknown; environment: unknown }
  | { kind: 'fcm'; fid: unknown }
  | { kind: 'web'; endpoint: unknown; p256dh: unknown; auth: unknown }

export function deviceRegistration(body: Record<string, unknown>): DeviceRegistration {
  if (body.kind === undefined && !('fid' in body)) {
    return 'endpoint' in body
      ? { kind: 'web', endpoint: body.endpoint, p256dh: body.p256dh, auth: body.auth }
      : { kind: 'apns', token: body.token, environment: body.environment }
  }
  if (body.kind !== 'fcm') {
    throw new HTTPError({ statusCode: 422, message: 'Unsupported device kind', data: { code: 'INVALID_DEVICE_KIND', field: 'kind' } })
  }
  const fields = Object.keys(body).filter(key => key !== 'kind' && key !== 'fid').sort()
  if (fields.length) {
    throw new HTTPError({ statusCode: 400, message: 'A Firebase installation registers with kind and fid', data: { code: 'INVALID_BODY', fields } })
  }
  return { kind: 'fcm', fid: body.fid }
}

function deviceAddress(device: DeviceRegistration): { column: 'token' | 'fid'; value: string } {
  if (device.kind === 'web') return { column: 'token', value: subscriptionEndpoint(device.endpoint) }
  if (device.kind === 'apns') return { column: 'token', value: apnsToken(device.token) }
  // Firebase Installations uses a 4-bit prefix and case-sensitive, unpadded base64url.
  if (typeof device.fid !== 'string' || !/^[c-f][A-Za-z0-9_-]{21}$/.test(device.fid)) {
    throw new HTTPError({ statusCode: 422, message: 'fid must be a Firebase installation ID', data: { code: 'INVALID_DEVICE_FID', field: 'fid' } })
  }
  return { column: 'fid', value: device.fid }
}

export async function registerDevice(
  db: DbClient,
  input: DeviceRegistration & { userId: string; sessionId: string; resume?: boolean },
): Promise<boolean> {
  const address = deviceAddress(input)
  const environment = input.kind === 'apns' ? deviceEnvironment(input.environment) : null
  const p256dh = input.kind === 'web' ? subscriptionKey(input.p256dh, 'p256dh') : null
  const auth = input.kind === 'web' ? subscriptionKey(input.auth, 'auth') : null
  // The Better Auth read authorizes the request. This same-statement guard
  // prevents a revoked or expired session from winning a later device write.
  // Automatic reattach needs an existing registration for this account.
  const result = await execute(db, `
    INSERT INTO device_tokens (${address.column}, kind, user_id, session_id, environment, p256dh, auth)
    SELECT ?, ?, userId, id, ?, ?, ? FROM session
    WHERE id = ? AND userId = ? AND expiresAt > unixepoch()
      AND (? = 0 OR EXISTS (
        SELECT 1 FROM device_tokens d WHERE d.${address.column} = ? AND d.kind = ? AND d.user_id = session.userId
      ))
    ON CONFLICT (${address.column}) DO UPDATE SET
      user_id = excluded.user_id,
      session_id = excluded.session_id,
      environment = excluded.environment,
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `, [address.value, input.kind, environment, p256dh, auth, input.sessionId, input.userId,
    input.resume ? 1 : 0, address.value, input.kind])
  if (result.meta.changes === 1) return true
  if (input.resume) return false
  throw new HTTPError({ statusCode: 401, message: 'A current session is required to register a device', data: { code: 'UNAUTHORIZED', field: 'session' } })
}

export async function unregisterDevice(
  db: DbClient,
  input: DeviceRegistration,
  owner: { userId: string; sessionId: string },
): Promise<void> {
  // An older signed-in session cannot unregister a token since reassigned to a new session.
  const address = deviceAddress(input)
  await execute(db, `DELETE FROM device_tokens WHERE ${address.column} = ? AND kind = ? AND user_id = ? AND session_id = ?`, [address.value, input.kind, owner.userId, owner.sessionId])
}

export type UserDevice = { sessionId: string; updated_at: string } & (
  | { kind: 'fcm'; fid: string }
  | { kind: 'apns'; token: string; environment: 'sandbox' | 'production' }
  | { kind: 'web'; token: string; p256dh: string; auth: string })

/** Every device the person is signed in on; a session that ends takes its devices with it. */
export async function listUserDevices(db: DbClient, userId: string): Promise<UserDevice[]> {
  const rows = await queryAll<{ kind: UserDevice['kind']; token: string | null; fid: string | null; session_id: string; updated_at: string; environment: 'sandbox' | 'production' | null; p256dh: string | null; auth: string | null }>(
    db, `SELECT d.kind, d.token, d.fid, d.session_id, d.updated_at, d.environment, d.p256dh, d.auth
      FROM device_tokens d JOIN session s ON s.id = d.session_id AND s.userId = d.user_id
      WHERE d.user_id = ? AND s.expiresAt > unixepoch() ORDER BY d.kind, d.token, d.fid`, [userId],
  )
  // The table's check constraint guarantees each kind's columns; a row that breaks it is reported, not skipped.
  return rows.map((row) => {
    const registration = { sessionId: row.session_id, updated_at: row.updated_at }
    if (row.kind === 'fcm' && row.fid) return { ...registration, kind: 'fcm', fid: row.fid }
    if (row.kind === 'apns' && row.token && row.environment) return { ...registration, kind: 'apns', token: row.token, environment: row.environment }
    if (row.kind === 'web' && row.token && row.p256dh && row.auth) return { ...registration, kind: 'web', token: row.token, p256dh: row.p256dh, auth: row.auth }
    throw new Error(`device_tokens row for user ${userId} is missing its ${row.kind} fields`)
  })
}

// A delayed provider response must preserve a registration renewed after dispatch.
export async function retireDevice(db: DbClient, input: { userId: string; device: UserDevice }): Promise<void> {
  const { device } = input
  await execute(db, `DELETE FROM device_tokens WHERE kind = ? AND token IS ? AND fid IS ? AND user_id = ? AND session_id = ? AND updated_at = ?
    AND environment IS ? AND p256dh IS ? AND auth IS ?`, [
    device.kind, device.kind === 'fcm' ? null : device.token, device.kind === 'fcm' ? device.fid : null,
    input.userId, device.sessionId, device.updated_at,
    device.kind === 'apns' ? device.environment : null,
    device.kind === 'web' ? device.p256dh : null,
    device.kind === 'web' ? device.auth : null,
  ])
}
