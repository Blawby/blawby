import { $fetch } from 'ofetch'
import { getErrorMessage } from '~/utils/errors'

export function googleSignInOptions(callbackURL?: string, loginHint?: string) {
  return {
    provider: 'google' as const,
    ...(loginHint ? { loginHint } : {}),
    ...(callbackURL ? { callbackURL } : {}),
  }
}

export function oauthContinuationDestination(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  if ('url' in data && typeof data.url === 'string') return data.url
  if ('redirect_uri' in data && typeof data.redirect_uri === 'string') return data.redirect_uri
  return ''
}

/**
 * The registered client's display name, logo and privacy policy for the
 * sign-in and consent screens. Both screens asked the same endpoint the same way and narrowed the
 * snake_case response inline; this is that one read.
 *
 * Null means the request had no client to look up; both screens show their
 * generic copy for that, never a stand-in name. A lookup that fails throws, and
 * the screen says so: `isLapsedOAuthRequest` names the one failure a person can
 * act on, a request Better Auth no longer accepts.
 */
export interface OAuthClientPrelogin {
  clientName: string | null
  logoUri: string | null
  policyUri: string | null
}

export async function fetchOAuthClientPrelogin(clientId: unknown, oauthQuery: string): Promise<OAuthClientPrelogin | null> {
  // ofetch resolves no base URL, so the relative path only works in a browser.
  // Saying that here beats a server caller getting "Failed to parse URL" back
  // as an indistinguishable failure.
  if (!import.meta.client) throw new Error('fetchOAuthClientPrelogin runs in the browser only')
  if (typeof clientId !== 'string' || !clientId) return null
  const data: unknown = await $fetch('/api/auth/oauth2/public-client-prelogin', {
    method: 'POST',
    body: { client_id: clientId, oauth_query: oauthQuery },
  })
  if (!data || typeof data !== 'object') return null
  return {
    clientName: 'client_name' in data && typeof data.client_name === 'string' && data.client_name ? data.client_name : null,
    logoUri: 'logo_uri' in data && typeof data.logo_uri === 'string' && data.logo_uri ? data.logo_uri : null,
    // Better Auth's public client fields carry the policy the client registered (`policy_uri`); a link the app never gave is not invented.
    policyUri: 'policy_uri' in data && typeof data.policy_uri === 'string' && URL.canParse(data.policy_uri) && new URL(data.policy_uri).protocol === 'https:' ? data.policy_uri : null,
  }
}

/** Better Auth answers `invalid_signature` for a signed request it no longer accepts, expired or altered: only the app that started it can start another. */
export function isLapsedOAuthRequest(cause: unknown): boolean {
  return getErrorMessage(cause, '') === 'invalid_signature'
}
