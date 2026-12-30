import { isDemoOrganization } from '~/shared/demo'
import { isAPIError } from 'better-auth/api'
import { HTTPError, type H3Event } from 'nitro'
import { createAuth, type CloudflareEnv } from '~/server/utils/auth'
import type { PlatformAdminPermission } from '~/server/utils/platform-admin-access'

export async function hasPlatformEventPermission(
  event: H3Event,
  env: CloudflareEnv,
  permissions: PlatformAdminPermission,
): Promise<boolean> {
  try {
    const result = await createAuth(env).api.userHasPermission({
      body: { permissions },
      headers: event.req.headers,
    })
    return result.success
  } catch (error) {
    if (!isAPIError(error)) throw error
    if (error.statusCode === 401 || error.statusCode === 403) return false
    throw new HTTPError({ statusCode: error.statusCode, message: error.message, data: error.body, cause: error })
  }
}


export function assertDemoOrganizationWriteAccess(organization: { subdomain?: string | null }, platformAdmin: boolean, field?: string) {
  if (isDemoOrganization(organization) && !platformAdmin) {
    throw new HTTPError({ status: 403, message: 'Demo organization is read-only', data: { code: 'DEMO_ORGANIZATION_READ_ONLY', ...(field && { field }) } })
  }
}

export async function canWriteDemoOrganization(event: H3Event, env: CloudflareEnv, organization: { subdomain?: string | null }) {
  return !isDemoOrganization(organization) || await hasPlatformEventPermission(event, env, { platform: ['access'] })
}

export async function assertDemoWriteAccess(event: H3Event, env: CloudflareEnv, organization: { subdomain?: string | null }) {
  assertDemoOrganizationWriteAccess(organization, await canWriteDemoOrganization(event, env, organization))
}
