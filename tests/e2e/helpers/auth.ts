import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { E2E_ADMIN_ID, E2E_PASSWORD, findE2eAuthFixture } from '../../../config/development-auth-fixtures'
import { seededTenant } from '../seed/manifest'
import { devLoginHeaders } from '../test-env'

// Auth requests use the platform URL explicitly supplied by their caller.
export function authRequestHeaders(baseURL: string): Record<string, string> {
  return { origin: new URL(baseURL).origin, ...devLoginHeaders() }
}

// E2E signs in as seeded actors; with no user named, the seeded platform
// administrator, who owns every seeded business. Deployed checks sign in once
// in tests/deployed/global-setup.ts.
function credential(userId: string | undefined, organizationId?: string) {
  const fixture = findE2eAuthFixture(userId ?? E2E_ADMIN_ID)
  const tenant = fixture.memberships?.[0]?.tenant
  return { fixture, email: fixture.email, password: E2E_PASSWORD, organizationId: organizationId ?? (tenant ? seededTenant(tenant).organizationId : undefined) }
}

export async function loginAs(request: APIRequestContext, baseURL: string, userId?: string, targetOrganizationId?: string) {
  const { fixture, email, password, organizationId } = credential(userId, targetOrganizationId)
  const headers = authRequestHeaders(baseURL)
  const res = await request.post(`${baseURL}/api/auth/sign-in/email`, {
    maxRetries: 0,
    timeout: 15_000,
    headers,
    data: {
      email,
      password,
      rememberMe: false,
    },
  })
  expect(res.status(), await res.text()).toBe(200)

  if (organizationId) {
    const activeOrganization = await request.post(`${baseURL}/api/auth/organization/set-active`, {
      headers,
      data: { organizationId },
    })
    expect(activeOrganization.status(), await activeOrganization.text()).toBe(200)
  }

  const session = await request.get(`${baseURL}/api/auth/get-session`)
  expect(session.status(), await session.text()).toBe(200)
  await expect(session.json()).resolves.toMatchObject({
    user: { id: fixture.id },
    ...(organizationId && { session: { activeOrganizationId: organizationId } }),
  })
  return res
}

export async function sendOrganizationInvitation(request: APIRequestContext, baseURL: string, organizationId: string, email: string, role: 'member' | 'admin') {
  const response = await request.post('/api/auth/organization/invite-member', {
    headers: authRequestHeaders(baseURL), data: { organizationId, email, role },
  })
  expect(response.status(), await response.text()).toBe(200)
  return (await response.json() as { id: string }).id
}

export async function acceptOrganizationInvitation(request: APIRequestContext, baseURL: string, invitationId: string) {
  const response = await request.post('/api/auth/organization/accept-invitation', {
    headers: authRequestHeaders(baseURL), data: { invitationId },
  })
  expect(response.status(), await response.text()).toBe(200)
  return (await response.json() as { member: { id: string; role: string; organizationId: string } }).member
}
