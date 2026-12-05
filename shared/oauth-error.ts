/** Better Auth owns these codes; state_mismatch includes expiry and verification failures. */
export function oauthErrorMessage(code: unknown, description?: unknown): string {
  if (typeof code !== 'string' || !code) return ''
  let message: string
  switch (code) {
    case 'state_mismatch':
    case 'state_security_mismatch':
    case 'state_not_found':
      message = 'The connection request expired or could not be verified. Start again in the same browser.'
      break
    case 'access_denied':
      message = 'Authorization was cancelled or denied. Start again and approve the requested access.'
      break
    case 'invalid_client':
      message = 'The connection client is unrecognized or outdated. If you are connecting an AI assistant (such as ChatGPT or Claude), delete your old connector in assistant settings and add a fresh connection using the MCP setup guide.'
      break
    case 'account_already_linked_to_different_user':
      message = 'This provider account is already linked to another Blawby user. Choose a different account or sign in as the user who linked it.'
      break
    case 'unable_to_get_user_info':
      message = 'The provider could not return your account information. Start again; if it still fails, check your provider account access.'
      break
    default:
      message = 'The provider connection failed. Start again.'
  }
  return `${message} (${code})${typeof description === 'string' && description ? ` ${description}` : ''}`
}
