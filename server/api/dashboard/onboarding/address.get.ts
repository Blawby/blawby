import { defineHandler, HTTPError } from 'nitro'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { readNameAddress } from '~/server/utils/onboarding-screen'

/** The website address a business name gets, shown under the name while the owner types it. */
export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  if (!env.DB) throw new HTTPError({ statusCode: 503, message: 'Database not available', data: { code: 'DATABASE_UNAVAILABLE' } })
  const session = await getAuthSession(event, env)
  if (!session?.user?.id) throw new HTTPError({ statusCode: 401, message: 'Authentication required', data: { code: 'AUTHENTICATION_REQUIRED' } })
  const name = event.url.searchParams.get('name')?.trim()
  if (!name) throw new HTTPError({ statusCode: 400, message: 'Send the business name', data: { code: 'INVALID_QUERY' } })
  return jsonResponse(await readNameAddress(env, env.DB, session.user.id, name), { headers: { 'cache-control': 'private, no-store' } })
})
