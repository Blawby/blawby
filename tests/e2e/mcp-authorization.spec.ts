import { expect, test } from '@playwright/test'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs } from './helpers/auth'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { mcpRequest } from './helpers/mcp'
import { seededTenant } from './seed/manifest'

// What any principal may see and invoke on a tenant it does not belong to.

test.describe('stateless MCP server', () => {

  test('unscoped tool discovery fits Claude’s limit and inaccessible tenants yield no tools', async ({ request, baseURL }) => {
    await loginAs(request, baseURL!, 'user-e2e-mcp-fresh-inaccessible')
    const missingOrganizationId = `org-missing-${Date.now()}`

    const discovery = await mcpRequest(request, baseURL!, { method: 'tools/list' })
    expect(discovery.status()).toBe(200)
    const { result } = await discovery.json()
    expect(result.tools).toContainEqual(expect.objectContaining({ name: 'list_organizations' }))
    expect(result.nextCursor).toBeUndefined()
    const bytes = (await discovery.body()).byteLength
    console.info('[e2e-mcp] tools/list', { tools: result.tools.length, bytes })
    expect(bytes).toBeLessThanOrEqual(240_000)
    for (const name of ['record_stay_payment', 'delete_stay_payment', 'mark_order_ready']) {
      expect(result.tools).toContainEqual(expect.objectContaining({
        name, annotations: expect.objectContaining({ readOnlyHint: false, destructiveHint: true, openWorldHint: true }),
      }))
    }

    const wrongOrgTools = await mcpRequest(request, baseURL!, { method: 'tools/list', organizationId: missingOrganizationId })
    expect(wrongOrgTools.status()).toBe(200)
    expect(((await wrongOrgTools.json()) as { result: { tools: unknown[] } }).result.tools).toEqual([])

    // A blank header is not "no tenant selected": it names a tenant that
    // resolves to nothing, and must fail closed the same way.
    for (const header of ['x-blawby-organization-id']) {
      const blankOrgTools = await mcpRequest(request, baseURL!, {
        method: 'tools/list',
        extraHeaders: { [header]: '   ' },
      })
      expect(blankOrgTools.status()).toBe(200)
      expect(((await blankOrgTools.json()) as { result: { tools: unknown[] } }).result.tools).toEqual([])
    }

    const wrongOrg = await mcpRequest(request, baseURL!, {
      method: 'tools/call',
      toolName: 'get_organization',
      args: { organization_id: missingOrganizationId },
    })
    expect(wrongOrg.status()).toBe(200)
    expect((await wrongOrg.json()).result?.isError).toBe(true)
  })
})

test('Growth Google Ads writes explain the plan requirement and link to tenant billing', async ({ request, baseURL }) => {
  await loginAs(request, baseURL!, 'user-e2e-ncls-owner')
  const tenant = seededTenant('legal')
  const tools = [
    ['create_google_ads_search_campaign', {
      name: 'Consultations', daily_budget_micros: 1_000_000, target_url: 'https://example.com/legal',
      keywords: [{ text: 'legal consultation', match_type: 'EXACT' }],
      headlines: ['Legal Consultations', 'Talk With An Attorney', 'Request A Consultation'],
      descriptions: ['Learn how our legal team can help.', 'Request an appointment with an attorney.'],
      contains_eu_political_advertising: false,
    }],
    ['update_google_ads_campaign', { campaign_id: '123', status: 'PAUSED' }],
  ] as const
  for (const [toolName, args] of tools) {
    const response = await mcpRequest(request, baseURL!, {
      method: 'tools/call', toolName, args: { ...args, organization_id: tenant.organizationId },
    })
    expect(response.status()).toBe(200)
    const { result } = await response.json()
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text)).toEqual({
      status: 403,
      code: 'ENTITLEMENT_REQUIRED',
      message: "This organization's plan does not include Google Ads Management. Ask an organization owner to review Plan and billing.",
      organization_id: tenant.organizationId,
      dashboard_url: new URL(`/dashboard/${tenant.slug}/billing`, baseURL).href,
    })
  }
})

test('Google Ads diagnostics are read-only tools for the selected Growth tenant', async ({ request, baseURL }) => {
  await loginAs(request, baseURL!, 'user-e2e-ncls-owner')
  const tenant = seededTenant('legal')
  const toolNames = [
    'query_google_ads_change_history',
    'get_campaign_delivery_diagnostics',
    'list_conversion_actions',
    'get_conversion_tracking_health',
  ]
  const catalog = await mcpRequest(request, baseURL!, { method: 'tools/list', organizationId: tenant.organizationId })
  expect(catalog.status()).toBe(200)
  const { result } = await catalog.json()
  const diagnostics = result.tools.filter((tool: { name: string }) => toolNames.includes(tool.name))
  expect(diagnostics.map((tool: { name: string }) => tool.name).sort()).toEqual(toolNames.sort())
  expect(result._meta['blawby/catalogFingerprint']).toMatch(/^sha256:[0-9a-f]{64}$/)
  for (const tool of diagnostics) {
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    expect(tool.outputSchema).toMatchObject({ type: 'object' })
  }

  const response = await mcpRequest(request, baseURL!, {
    method: 'tools/call', toolName: 'list_conversion_actions', args: { organization_id: tenant.organizationId },
  })
  expect(response.status()).toBe(200)
  const { result: disconnected } = await response.json()
  expect(disconnected.isError).toBe(true)
  expect(JSON.parse(disconnected.content[0].text)).toMatchObject({
    status: 409,
    message: expect.stringContaining("Google Ads isn't connected for this business. Connect it in the Blawby dashboard under Menu > Connections > Google Ads. Steps: https://blawby.com/docs/connect-google-ads-to-blawby"),
  })
})


test('order operations follow the permissions of the selected business', async ({ playwright, request, baseURL }) => {
  const base = baseURL!
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(base).hostname), 'Uses an isolated local workspace')
  const other = seededTenant('experience')
  const headers = authRequestHeaders(base)
  await loginAs(request, base)
  const slug = `e2e-order-access-${crypto.randomUUID().slice(0, 8)}`
  const created = await request.post('/api/auth/organization/create', {
    headers, data: { name: slug, slug, default_currency: 'USD', timezone: 'America/New_York', keepCurrentActiveOrganization: true },
  })
  expect(created.status(), await created.text()).toBe(200)
  const { id: organizationId } = await created.json() as { id: string }
  const conversationId = crypto.randomUUID()
  const roles = [
    ['restaurant_manager', 'user-e2e-demo-owner', true],
    ['admin', 'user-e2e-demo-role-owner', true],
    ['member', 'user-e2e-pottery-owner', false],
    ['kitchen', 'user-e2e-pottery-location-owner', false],
    ['host', 'user-e2e-ncls-owner', false],
  ] as const
  try {
    const provisioned = await request.post('/api/organizations', {
      headers, data: { organization_id: organizationId, name: slug, subdomain: slug, vertical: 'restaurant', source_locale: 'en' },
    })
    expect(provisioned.status(), await provisioned.text()).toBe(200)
    for (const [role, userId, allowed] of roles) {
      const actor = findE2eAuthFixture(userId)
      const workspace = await playwright.request.newContext({ baseURL: base })
      try {
        await loginAs(workspace, base, actor.id)
        const invitation = await request.post('/api/auth/organization/invite-member', {
          headers, data: { organizationId, email: actor.email, role },
        })
        expect(invitation.status(), await invitation.text()).toBe(200)
        const { id: invitationId } = await invitation.json() as { id: string }
        await acceptOrganizationInvitation(workspace, base, invitationId)

        const orders = await workspace.get('/api/dashboard/orders', { params: { org: slug, conversation_id: conversationId } })
        expect.soft(orders.status(), role).toBe(allowed ? 200 : 403)
        if (orders.ok()) expect.soft(await orders.json()).toMatchObject({ order: null })

        const catalog = await mcpRequest(workspace, base, { method: 'tools/list', organizationId })
        const { result } = await catalog.json()
        const tools = result.tools.map((tool: { name: string }) => tool.name)
        for (const name of ['list_orders', 'fulfill_order', 'mark_order_ready']) expect.soft(tools.includes(name), role).toBe(allowed)
        const list = await mcpRequest(workspace, base, {
          method: 'tools/call', toolName: 'list_orders', args: { organization_id: organizationId, conversation_id: conversationId },
        })
        const { result: read } = await list.json()
        expect.soft(read.isError, role).toBe(!allowed)
        if (read.isError) expect.soft(JSON.parse(read.content[0].text), role).toMatchObject({ status: 403, code: 'INSUFFICIENT_PERMISSIONS' })
        else expect.soft(read.structuredContent).toMatchObject({ orders: [] })

        const missingOrder = crypto.randomUUID()
        const fulfill = await workspace.post(`/api/dashboard/orders/${missingOrder}/fulfill`, { params: { org: slug }, data: {} })
        expect.soft(fulfill.status(), role).toBe(allowed ? 404 : 403)
        const fulfillment = await mcpRequest(workspace, base, {
          method: 'tools/call', toolName: 'fulfill_order', args: { organization_id: organizationId, order_id: missingOrder },
        })
        const { result: write } = await fulfillment.json()
        expect.soft(write.isError).toBe(true)
        expect.soft(JSON.parse(write.content[0].text), role).toMatchObject({
          status: allowed ? 404 : 403, code: allowed ? 'ORDER_NOT_FOUND' : 'INSUFFICIENT_PERMISSIONS',
        })

        if (role === 'restaurant_manager') {
          const foreignList = await workspace.get('/api/dashboard/orders', { params: { org: other.slug, conversation_id: conversationId } })
          expect.soft(foreignList.status()).toBe(404)
          expect.soft(tools).not.toContain('set_pickup')
          expect.soft(tools).not.toContain('save_shipping_zone')
          const params = { org: slug }
          for (const [path, status] of [
            ['/api/dashboard/payments', 404],
            ['/api/dashboard/payments?view=payouts', 403],
            ['/api/dashboard/members/invitations', 403],
            ['/api/billing/status', 403],
          ] as const) {
            const denied = await workspace.get(path, { params })
            expect.soft(denied.status(), path).toBe(status)
          }
          const pickup = await workspace.put('/api/dashboard/shipping/pickup', {
            params, headers, data: { location_id: 'missing-location', pickup_enabled: true },
          })
          expect.soft(await pickup.json()).toMatchObject({ message: 'Not found or access denied' })
          expect.soft(pickup.status()).toBe(404)
          const refund = await workspace.post('/api/dashboard/payments/refund', {
            params, headers, data: { action: 'prepare', payment_id: 'missing-payment', amount: 1 },
          })
          expect.soft(refund.status()).toBe(404)
        }
      } finally {
        await workspace.dispose()
      }
    }
  } finally {
    const removed = await request.post('/api/auth/organization/delete', { headers, data: { organizationId } })
    expect(removed.status(), await removed.text()).toBe(200)
    const inaccessible = await request.get('/api/dashboard/orders', { params: { org: slug, conversation_id: conversationId } })
    expect(inaccessible.status()).toBe(404)
  }
})
