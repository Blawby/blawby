import { expect, test } from '@playwright/test'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs, sendOrganizationInvitation } from './helpers/auth'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { seededTenant } from './seed/manifest'
import { contentScreenEndpoint, websiteScreenEndpoint } from '../../shared/catalog-routes'
import type { CatalogScreenDocument } from '../../shared/catalog-screen'

test('the demo owner sees the newsletter sending limit as text', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('restaurant')
  await loginAs(page.request, baseURL!, 'user-e2e-demo-owner')
  await page.goto(`/dashboard/${tenant.slug}/website/newsletter`)
  const notice = 'Newsletter sending is not available on demo businesses.'
  const pane = page.locator('#dashboard-panel-newsletter')
  const message = pane.getByText(notice, { exact: true })
  await expect(message).toBeVisible()
  expect(await message.evaluate(element => element.closest('a[href], button, [role="button"], [role="link"]')?.tagName ?? null)).toBeNull()
  await expect(pane.getByRole('textbox', { name: 'Sender email' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('newsletter-demo-owner.png') })
})

test('demo website and language writes return readable coded refusals without changing saved state', async ({ page, baseURL }, testInfo) => {
  const { request } = page
  const tenant = seededTenant('restaurant')
  await loginAs(request, baseURL!, 'user-e2e-demo-owner')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  try {
    const settingsPath = `/api/dashboard/settings?org=${tenant.slug}`
    const languagesPath = `/api/editor/organizations/${tenant.organizationId}/locales`
    const settingsRead = await request.get(settingsPath)
    expect(settingsRead.status(), await settingsRead.text()).toBe(200)
    const settings = await settingsRead.json() as { settings: { brand_description: string | null; announcement: { headline: string } | null } }
    const languagesRead = await request.get(languagesPath)
    expect(languagesRead.status(), await languagesRead.text()).toBe(200)
    const languages = await languagesRead.json() as { languages: { locale: string; is_source: number }[] }
    const source = languages.languages.find(language => language.is_source === 1)
    expect(source).toBeDefined()
    if (!source) throw new Error('The seeded demo has no saved source language')

    const editor = await page.goto(`/dashboard/${tenant.slug}/website/brand/description`)
    expect(editor?.status()).toBe(200)
    const description = page.locator('#dashboard-panel-organization-description')
    await expect(description.getByRole('heading', { name: 'Description', exact: true })).toBeVisible()
    await expect(description.getByText(settings.settings.brand_description || 'Not set', { exact: true })).toBeVisible()
    await expect(description.getByRole('textbox', { name: 'Description', exact: true })).toHaveCount(0)
    await expect(description.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('legal-walk-demo-description.png') })
    const readOnlyScreens = [
      'brand/name', 'brand/description', 'brand/contact', 'brand/color', 'brand/font', 'brand/navigation',
      'brand/logo', 'brand/favicon', 'brand/sharing-image', 'brand/announcement/visibility', 'brand/announcement/headline',
      'brand/announcement/description', 'brand/announcement/button', 'brand/announcement/image',
      'preferences/status', 'preferences/currency', 'preferences/reviews',
    ]
    for (const screen of readOnlyScreens) {
      const response = await request.get(websiteScreenEndpoint(tenant.slug, screen))
      expect(response.status(), screen).toBe(200)
      const document = await response.json() as CatalogScreenDocument
      expect(document.fields, screen).toEqual([])
      expect(document.commit, screen).toBeUndefined()
      expect(document.logo_edit, screen).toBeUndefined()
      expect(document.save_label, screen).toBeUndefined()
    }
    const inquiry = await request.get(contentScreenEndpoint(tenant.slug, 'questions', { owner: 'inquiry' }))
    expect(inquiry.status()).toBe(200)
    const inquiryForm = await inquiry.json() as CatalogScreenDocument
    expect(inquiryForm.header_actions).toBeUndefined()
    expect(inquiryForm.rows.every(row => row.group === 'main')).toBe(true)
    const announcement = await page.goto(`/dashboard/${tenant.slug}/website/brand/announcement/headline`)
    expect(announcement?.status()).toBe(200)
    const headline = page.locator('#dashboard-panel-organization-announcement-headline')
    await expect(headline.getByRole('heading', { name: 'Headline', exact: true })).toBeVisible()
    await expect(headline.getByText(settings.settings.announcement?.headline || 'Not set', { exact: true })).toBeVisible()
    await expect(headline.getByRole('textbox')).toHaveCount(0)
    await expect(headline.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
    await headline.screenshot({ path: testInfo.outputPath('legal-walk-demo-announcement.png') })
    const announcementWrite = await request.patch(settingsPath, { data: { announcement: { headline: 'A refused headline' } } })
    expect(announcementWrite.status()).toBe(403)
    expect(await announcementWrite.json()).toEqual({ error: 'Demo organization is read-only', code: 'DEMO_ORGANIZATION_READ_ONLY' })

    const settingsWrite = await request.patch(settingsPath, { data: { brand_description: settings.settings.brand_description } })
    expect(settingsWrite.status(), await settingsWrite.text()).toBe(403)
    expect(await settingsWrite.json()).toEqual({ error: 'Demo organization is read-only', code: 'DEMO_ORGANIZATION_READ_ONLY' })

    for (const action of ['add', 'publish', 'disable']) {
      const response = await request.post(`${languagesPath}/${source.locale}/${action}`)
      expect(response.status(), await response.text()).toBe(403)
      expect(await response.json()).toMatchObject({
        error: true, status: 403, message: 'Demo organization is read-only',
        data: { code: 'DEMO_ORGANIZATION_READ_ONLY' },
      })
    }

    const productId = tenant.products['tables-brooklyn']!.id
    const productPath = `/api/editor/organizations/${tenant.organizationId}/products/${productId}?editor=1`
    const productRead = await request.get(productPath)
    expect(productRead.status(), await productRead.text()).toBe(200)
    const product = await productRead.json()
    // The editor's translation fields save through the dashboard localization endpoint.
    const translationWrite = await request.put(`/api/dashboard/localization?org=${tenant.slug}`, { data: { resource_type: 'product', resource_id: productId, locale: source.locale, values: {} } })
    expect(translationWrite.status(), await translationWrite.text()).toBe(403)
    expect(await translationWrite.json()).toMatchObject({
      error: true, status: 403, message: 'Demo organization is read-only',
      data: { code: 'DEMO_ORGANIZATION_READ_ONLY' },
    })
    const savedProduct = await request.get(productPath)
    expect(savedProduct.status(), await savedProduct.text()).toBe(200)
    expect(await savedProduct.json()).toEqual(product)

    const savedSettings = await request.get(settingsPath)
    expect(savedSettings.status(), await savedSettings.text()).toBe(200)
    expect(await savedSettings.json()).toEqual(settings)
    const savedLanguages = await request.get(languagesPath)
    expect(savedLanguages.status(), await savedLanguages.text()).toBe(200)
    expect(await savedLanguages.json()).toEqual(languages)
  } finally { release() }
})

test('a native dashboard link signs a fresh browser into the explicit workspace once', async ({ request, playwright, baseURL }) => {
  const tenant = seededTenant('restaurant')
  const signedIn = await loginAs(request, baseURL!, 'user-e2e-demo-owner')
  const { token } = await signedIn.json() as { token: string }
  const native = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } })
  const browser = await playwright.request.newContext({ baseURL })
  try {
    const anonymous = await browser.get('/api/auth/get-session')
    expect(anonymous.status()).toBe(200)
    expect(await anonymous.json()).toBeNull()
    const website = await native.get('/api/dashboard/settings', { params: { org: tenant.slug, view: 'website' } })
    expect(website.status(), await website.text()).toBe(200)
    const { content_editors } = await website.json() as { content_editors: { id: string; label: string; summary: string; to: string }[] }
    const editors = new Map(content_editors.map(editor => [editor.id, editor]))
    for (const id of ['pages', 'blog', 'posts', 'qa', 'newsletter']) {
      expect(editors.get(id)).toMatchObject({
        label: expect.stringMatching(/\S/), summary: expect.stringMatching(/\S/), to: `/dashboard/${tenant.slug}/website/${id}`,
      })
    }
    const paths = content_editors.map(editor => editor.to)
    paths.push(`/dashboard/${tenant.slug}/website/preferences/localization`, `/dashboard/${tenant.slug}?tab=overview`, `/dashboard/${tenant.slug}#overview`)
    for (const path of paths) {
      const started = await native.post('/api/dashboard/web-authorization', { data: { path } })
      expect(started.status(), await started.text()).toBe(200)
      const { authorization_url } = await started.json() as { authorization_url: string }
      expect(new URL(authorization_url).origin).toBe(new URL(baseURL!).origin)
      const opened = await browser.get(authorization_url, { maxRedirects: 0 })
      expect(opened.status(), await opened.text()).toBe(303)
      expect(opened.headers().location).toBe(path)
      expect(opened.headers()['cache-control']).toBe('private, no-store, max-age=0')
      expect(opened.headers()['referrer-policy']).toBe('no-referrer')
      const session = await browser.get('/api/auth/get-session')
      expect(session.status()).toBe(200)
      expect(await session.json()).toMatchObject({ user: { id: 'user-e2e-demo-owner' } })
      const repeated = await browser.get(authorization_url, { maxRedirects: 0 })
      expect(repeated.status(), await repeated.text()).toBe(400)
      expect(repeated.headers()['cache-control']).toBe('private, no-store, max-age=0')
      expect(repeated.headers()['referrer-policy']).toBe('no-referrer')
      expect(await repeated.json()).toMatchObject({ message: 'Invalid token' })
    }
  } finally { await native.dispose(); await browser.dispose() }
})

test('dashboard handoff rejects external, inferred and inaccessible destinations', async ({ request, baseURL }) => {
  await loginAs(request, baseURL!, 'user-e2e-demo-owner')
  for (const path of ['https://example.com/dashboard/ember-slice-demo', '//example.com', '/dashboard/app/website/pages', '/dashboard/account/profile', '/dashboard/%2f%2fexample.com', '/dashboard/ember-slice-demo/%2e%2e/harbor-legal-aid/website/pages', '/dashboard/ember-slice-demo/../harbor-legal-aid/website/pages']) {
    const response = await request.post('/api/dashboard/web-authorization', { data: { path } })
    expect(response.status(), await response.text()).toBe(400)
    expect(response.headers()['cache-control']).toBe('private, no-store, max-age=0')
    expect(response.headers()['referrer-policy']).toBe('no-referrer')
    expect(await response.json()).toMatchObject({ data: { code: 'INVALID_DASHBOARD_PATH', field: 'path' } })
  }
  const inaccessible = seededTenant('legal')
  const denied = await request.post('/api/dashboard/web-authorization', { data: { path: `/dashboard/${inaccessible.slug}/website/pages` } })
  expect(denied.status(), await denied.text()).toBe(404)
  expect(await denied.json()).toMatchObject({ data: { code: 'ORGANIZATION_NOT_FOUND' } })
  for (const endpoint of ['generate', 'verify']) {
    const response = await request.fetch(`/api/auth/one-time-token/${endpoint}`, { method: endpoint === 'generate' ? 'GET' : 'POST', data: endpoint === 'verify' ? { token: 'not-a-token' } : undefined })
    expect(response.status(), await response.text()).toBe(404)
  }
})


test('a dashboard link refuses membership removed after issuance and sets no browser session', async ({ request, playwright, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  const actor = findE2eAuthFixture('user-e2e-ncls-consultation-owner')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const member = await playwright.request.newContext({ baseURL })
  const browser = await playwright.request.newContext({ baseURL })
  let removed = false
  let originalRole: string | undefined
  try {
    await loginAs(request, baseURL!)
    await loginAs(member, baseURL!, actor.id)
    const roster = await request.get('/api/dashboard/members', { params: { org: tenant.slug } })
    expect(roster.status(), await roster.text()).toBe(200)
    const saved = (await roster.json() as { members: { id: string; userId: string; role: string }[] }).members.find(row => row.userId === actor.id)
    expect(saved).toBeDefined()
    if (!saved) throw new Error('The seeded attorney is not a member')
    originalRole = saved.role
    const scheduling = await request.get(`/api/organizations/${tenant.organizationId}/members/${saved.id}/scheduling`)
    expect(scheduling.status(), await scheduling.text()).toBe(200)
    expect((await scheduling.json()).scheduling).toBeNull()
    const started = await member.post('/api/dashboard/web-authorization', { data: { path: `/dashboard/${tenant.slug}/website/pages` } })
    expect(started.status(), await started.text()).toBe(200)
    const { authorization_url } = await started.json() as { authorization_url: string }
    const removal = await request.post('/api/auth/organization/remove-member', {
      headers: authRequestHeaders(baseURL!), data: { organizationId: tenant.organizationId, memberIdOrEmail: saved.id },
    })
    expect(removal.status(), await removal.text()).toBe(200)
    removed = true
    const opened = await browser.get(authorization_url, { maxRedirects: 0 })
    expect(opened.status(), await opened.text()).toBe(403)
    expect(await opened.json()).toMatchObject({ data: { code: 'WORKSPACE_ACCESS_CHANGED' } })
    expect(opened.headers()['set-cookie']).toBeUndefined()
    expect(opened.headers()['cache-control']).toBe('private, no-store, max-age=0')
    expect(opened.headers()['referrer-policy']).toBe('no-referrer')
    const session = await browser.get('/api/auth/get-session')
    expect(session.status()).toBe(200)
    expect(await session.json()).toBeNull()
  } finally {
    try {
      if (removed) {
        const invitation = await sendOrganizationInvitation(request, baseURL!, tenant.organizationId, actor.email, 'member')
        const joined = await acceptOrganizationInvitation(member, baseURL!, invitation)
        const restored = await request.post('/api/auth/organization/update-member-role', {
          headers: authRequestHeaders(baseURL!), data: { organizationId: tenant.organizationId, memberId: joined.id, role: originalRole },
        })
        expect(restored.status(), await restored.text()).toBe(200)
        const roster = await request.get('/api/dashboard/members', { params: { org: tenant.slug } })
        expect(roster.status()).toBe(200)
        expect((await roster.json() as { members: { userId: string; role: string }[] }).members.find(row => row.userId === actor.id)?.role).toBe(originalRole)
      }
    } finally {
      await member.dispose()
      await browser.dispose()
      await release()
    }
  }
})

test('connection and dashboard tickets cannot cross-redeem or be relabeled, and each original link still works', async ({ request, playwright, baseURL }) => {
  await loginAs(request, baseURL!, 'user-e2e-demo-owner')
  const tenant = seededTenant('restaurant')
  const started = await request.post('/api/dashboard/connection-authorization', {
    headers: { 'x-blawby-token-purpose': 'dashboard' },
    params: { org: tenant.slug }, data: { integration: 'google-calendar', attempt: crypto.randomUUID() },
  })
  expect(started.status(), await started.text()).toBe(200)
  const connection = new URL((await started.json() as { authorization_url: string }).authorization_url)
  const connectionToken = connection.searchParams.get('ticket')!
  expect(connectionToken.startsWith('connection.')).toBe(true)
  const path = `/dashboard/${tenant.slug}/website/pages`
  const dashboardStart = await request.post('/api/dashboard/web-authorization', {
    headers: { 'x-blawby-token-purpose': 'connection' }, data: { path },
  })
  expect(dashboardStart.status(), await dashboardStart.text()).toBe(200)
  const dashboard = new URL((await dashboardStart.json() as { authorization_url: string }).authorization_url)
  const dashboardToken = dashboard.searchParams.get('token')!
  expect(dashboardToken.startsWith('dashboard.')).toBe(true)
  const browser = await playwright.request.newContext({ baseURL })
  try {
    const wrongDashboard = new URL(dashboard)
    wrongDashboard.searchParams.set('token', connectionToken)
    const dashboardRefusal = await browser.get(wrongDashboard.href, { maxRedirects: 0 })
    expect(dashboardRefusal.status()).toBe(400)
    expect(await dashboardRefusal.json()).toMatchObject({ data: { code: 'INVALID_DASHBOARD_LINK' } })
    expect(dashboardRefusal.headers()['set-cookie']).toBeUndefined()

    wrongDashboard.searchParams.set('token', connectionToken.replace(/^connection\./, 'dashboard.'))
    const relabeled = await browser.get(wrongDashboard.href, { maxRedirects: 0 })
    expect(relabeled.status()).toBe(400)
    expect(await relabeled.json()).toMatchObject({ message: 'Invalid token' })
    expect(relabeled.headers()['set-cookie']).toBeUndefined()

    const wrongConnection = new URL(connection)
    wrongConnection.searchParams.set('ticket', dashboardToken)
    const connectionRefusal = await browser.get(wrongConnection.href, { maxRedirects: 0 })
    expect(connectionRefusal.status()).toBe(302)
    const refused = new URL(connectionRefusal.headers().location!)
    expect(refused.protocol).toBe('krabiclaw:')
    expect(refused.hostname).toBe('connections')
    expect(refused.searchParams.get('error')).toBe('This authorization link is incomplete.')
    expect(connectionRefusal.headers()['set-cookie']).toBeUndefined()

    const opened = await browser.get(connection.href, { maxRedirects: 0 })
    expect(opened.status()).toBe(302)
    expect(new URL(opened.headers().location!).hostname).toBe('accounts.google.com')
    const signedOut = await browser.get('/api/auth/get-session')
    expect(signedOut.status()).toBe(200)
    expect(await signedOut.json()).toBeNull()

    const openedDashboard = await browser.get(dashboard.href, { maxRedirects: 0 })
    expect(openedDashboard.status()).toBe(303)
    expect(openedDashboard.headers().location).toBe(path)
    const session = await browser.get('/api/auth/get-session')
    expect(session.status()).toBe(200)
    expect(await session.json()).toMatchObject({ user: { id: 'user-e2e-demo-owner' } })
  } finally { await browser.dispose() }
})
