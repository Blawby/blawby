import { APIError } from 'better-auth/api'

import type { CloudflareEnv } from '~/server/utils/auth'

// Better Auth owns web authorization, encrypted grant storage and refresh.
// Its Apple provider has no revocation operation. Account deletion revokes the
// SDK's Services ID access token, or exchanges the iOS app's fresh code and
// revokes that bundle ID grant, using Apple's documented endpoints.

const APPLE = 'https://appleid.apple.com'
export const APPLE_AUTHORIZATION_CODE_HEADER = 'x-apple-authorization-code'

function base64url(bytes: ArrayBuffer | Uint8Array | string): string {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes)
  return btoa(String.fromCharCode(...raw)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/** Apple's longest client-secret lifetime, a little under six months. */
export const APPLE_CLIENT_SECRET_MAX_LIFETIME_SECONDS = 15_777_000

/**
 * The ES256 client secret Apple's token and revoke endpoints authenticate
 * with, for the native app (`APPLE_APP_BUNDLE_ID`) or the website's Services
 * ID. Null when the Sign in with Apple key is not configured.
 */
export async function appleClientSecret(env: CloudflareEnv, clientId: string, lifetimeSeconds: number): Promise<string | null> {
  const teamId = env.APPLE_TEAM_ID?.trim()
  const keyId = env.APPLE_KEY_ID?.trim()
  const privateKey = env.APPLE_PRIVATE_KEY?.trim()
  if (!teamId || !keyId || !privateKey) return null
  const pem = privateKey.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), char => char.charCodeAt(0)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const signingInput = `${base64url(JSON.stringify({ alg: 'ES256', kid: keyId }))}.${base64url(JSON.stringify({ iss: teamId, iat: now, exp: now + lifetimeSeconds, aud: APPLE, sub: clientId }))}`
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput))
  return `${signingInput}.${base64url(signature)}`
}

export async function appleDeletionClientSecret(env: CloudflareEnv, clientId: string): Promise<string> {
  const secret = await appleClientSecret(env, clientId, 300)
  if (!secret) {
    throw new APIError('INTERNAL_SERVER_ERROR', { code: 'APPLE_NOT_CONFIGURED', message: 'APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY are required to delete an account signed in with Apple.' })
  }
  return secret
}

/**
 * Exchanges the native app's fresh authorization code and checks it belongs to
 * the Apple account linked to this user. Returns the refresh token to revoke.
 */
export async function exchangeAppleAuthorizationCode(env: CloudflareEnv, code: string, appleAccountId: string): Promise<AppleRevocationGrant> {
  const clientSecret = await appleDeletionClientSecret(env, env.APPLE_APP_BUNDLE_ID)
  const response = await fetch(`${APPLE}/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.APPLE_APP_BUNDLE_ID, client_secret: clientSecret, code, grant_type: 'authorization_code' }),
  })
  const tokens = await response.json() as { refresh_token?: string; id_token?: string; error?: string }
  if (!response.ok || !tokens.refresh_token || !tokens.id_token) {
    throw new APIError('BAD_REQUEST', { code: 'APPLE_CODE_EXCHANGE_FAILED', message: `Apple did not accept the authorization code (${response.status}${tokens.error ? `: ${tokens.error}` : ''}). Sign in with Apple again and retry.` })
  }
  // Apple returned this token directly over TLS to Blawby's authenticated
  // request, so its claims are read, not re-verified.
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(tokens.id_token.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0)))) as { sub?: string }
  if (claims.sub !== appleAccountId) {
    throw new APIError('FORBIDDEN', { code: 'APPLE_ACCOUNT_MISMATCH', message: 'That Apple ID is not the one linked to this account.' })
  }
  return { token: tokens.refresh_token, tokenType: 'refresh_token', clientId: env.APPLE_APP_BUNDLE_ID, clientSecret }
}

export interface AppleRevocationGrant {
  token: string
  tokenType: 'access_token' | 'refresh_token'
  clientId: string
  clientSecret: string
}

export async function revokeAppleGrant(grant: AppleRevocationGrant): Promise<void> {
  const response = await fetch(`${APPLE}/auth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: grant.clientId, client_secret: grant.clientSecret, token: grant.token, token_type_hint: grant.tokenType }),
  })
  if (!response.ok) {
    throw new APIError('BAD_GATEWAY', { code: 'APPLE_REVOCATION_FAILED', message: `Apple did not revoke the Sign in with Apple grant (${response.status}): ${(await response.text()).slice(0, 300)}` })
  }
}
