import { expect, test } from '@playwright/test'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs, sendOrganizationInvitation } from './helpers/auth'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { mcpRequest } from './helpers/mcp'
import { seededTenant } from './seed/manifest'

// What any principal may see and invoke on a tenant it does not belong to.

test.describe('stateless MCP server', () => {

  test('a tenant the principal cannot reach yields no tools and no writes', async ({ request, baseURL }) => {
    await loginAs(request, baseURL!, 'user-e2e-mcp-fresh-inaccessible')
    const missingOrganizationId = `org-missing-${Date.now()}`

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
    'get_campaign_bidding_settings',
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
    expect(tool._meta['blawby/toolInfo']).toMatchObject({ domain: expect.any(String), minimumRole: expect.any(String) })
  }

  const response = await mcpRequest(request, baseURL!, {
    method: 'tools/call', toolName: 'list_conversion_actions', args: { organization_id: tenant.organizationId },
  })
  expect(response.status()).toBe(200)
  const { result: disconnected } = await response.json()
  expect(disconnected.isError).toBe(true)
  expect(JSON.parse(disconnected.content[0].text)).toMatchObject({
    status: 400,
    message: expect.stringContaining('Google Ads is not connected for this organization'),
  })
})


test('order operations follow the permissions of the selected business', async ({ browser, request, baseURL }) => {
  const base = baseURL!
  const restaurant = seededTenant('restaurant')
  const other = seededTenant('experience')
  const actor = findE2eAuthFixture('user-e2e-mcp-fresh-inaccessible')
  const headers = authRequestHeaders(base)
  await loginAs(request, base)
  const workspace = await browser.newContext({ baseURL: base })
  try {
    await loginAs(workspace.request, base, actor.id)
    const invitation = await sendOrganizationInvitation(request, base, restaurant.organizationId, actor.email, 'member')
    const membership = await acceptOrganizationInvitation(workspace.request, base, invitation)
    try {
      for (const [role, allowed] of [['restaurant_manager', true], ['admin', true], ['member', false], ['kitchen', false], ['host', false]] as const) {
        const change = await request.post('/api/auth/organization/update-member-role', {
          headers, data: { organizationId: restaurant.organizationId, memberId: membership.id, role },
        })
        expect(change.status(), await change.text()).toBe(200)
        const orders = await workspace.request.get('/api/dashboard/orders', { params: { org: restaurant.slug } })
        expect.soft(orders.status(), role).toBe(allowed ? 200 : 403)
        if (orders.ok()) expect.soft(await orders.json()).toMatchObject({ orders: [] })

        const catalog = await mcpRequest(workspace.request, base, { method: 'tools/list', organizationId: restaurant.organizationId })
        const { result } = await catalog.json()
        const tools = result.tools.map((tool: { name: string }) => tool.name)
        for (const name of ['list_orders', 'fulfill_order']) expect.soft(tools.includes(name), role).toBe(allowed)
        const list = await mcpRequest(workspace.request, base, {
          method: 'tools/call', toolName: 'list_orders', args: { organization_id: restaurant.organizationId },
        })
        const { result: read } = await list.json()
        expect.soft(read.isError, role).toBe(!allowed)
        if (!read.isError) expect.soft(read.structuredContent).toMatchObject({ orders: [] })

        const missingOrder = 'missing-order'
        const fulfill = await workspace.request.post(`/api/dashboard/orders/${missingOrder}/fulfill`, { params: { org: restaurant.slug }, data: {} })
        expect.soft(fulfill.status(), role).toBe(allowed ? 404 : 403)
        const fulfillment = await mcpRequest(workspace.request, base, {
          method: 'tools/call', toolName: 'fulfill_order', args: { organization_id: restaurant.organizationId, order_id: missingOrder },
        })
        const { result: write } = await fulfillment.json()
        expect.soft(write.isError).toBe(true)
        expect.soft(JSON.parse(write.content[0].text), role).toMatchObject({
          status: allowed ? 404 : 403, code: allowed ? 'ORDER_NOT_FOUND' : 'INSUFFICIENT_PERMISSIONS',
        })

        if (role === 'restaurant_manager') {
          const foreignList = await workspace.request.get('/api/dashboard/orders', { params: { org: other.slug } })
          expect.soft(foreignList.status()).toBe(404)
          expect.soft(tools).not.toContain('set_pickup')
          expect.soft(tools).not.toContain('save_shipping_zone')
          const params = { org: restaurant.slug }
          for (const [path, status] of [
            ['/api/dashboard/shipping', 404],
            ['/api/dashboard/payments', 404],
            ['/api/dashboard/payments?view=payouts', 403],
            ['/api/dashboard/members?view=invite', 403],
            ['/api/billing/status', 403],
          ] as const) {
            const denied = await workspace.request.get(path, { params })
            expect.soft(denied.status(), path).toBe(status)
          }
          const refund = await workspace.request.post('/api/dashboard/payments/refund', {
            params, headers, data: { action: 'prepare', payment_id: 'missing-payment', amount: 1 },
          })
          expect.soft(refund.status()).toBe(404)
        }
      }
    } finally {
      const removed = await request.post('/api/auth/organization/remove-member', {
        headers, data: { organizationId: restaurant.organizationId, memberIdOrEmail: membership.id },
      })
      expect(removed.status(), await removed.text()).toBe(200)
    }
  } finally {
    await workspace.close()
  }
})
