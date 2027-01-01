import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { dismissPreviewToolbar, embeddedDashboardDocument, saveDashboardFixesEvidence } from './helpers'
import { authRequestHeaders, loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'
import { E2E_ADMIN_ID } from '../../config/development-auth-fixtures'

// Plan and billing (#1504): its own Menu destination at O/billing. A legal
// practice made for the Starter case has no subscription, so it is what an
// owner on Starter sees: the plan, Choose a plan, and services whose
// requirements are not met. The seeded Clayhouse Studio is Growth on a
// test-mode subscription. Ember & Slice's second owner is turned admin and then
// member to read what they are shown. Each state is read at 800 and 1440, where
// the index either opens beside a pane or is the screen.

const WIDTHS = [800, 1440] as const
const GROWTH_OWNER_ID = 'user-e2e-pottery-owner'

/** Signs in as an organization's owner through Better Auth's admin impersonation, runs the walk, then restores the principal. */
async function asOwner(page: Page, baseURL: string, userId: string, organizationId: string, walk: () => Promise<void>) {
  expect(['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Owner impersonation is confined to isolated local D1').toBe(true)
  const principal = await (await page.request.get('/api/auth/get-session')).json() as { user: { id: string; role: string } }
  expect(principal.user.role).toBe('admin')
  let impersonated = false
  try {
    const impersonation = await page.request.post('/api/auth/admin/impersonate-user', { headers: authRequestHeaders(baseURL), data: { userId } })
    expect(impersonation.status(), await impersonation.text()).toBe(200)
    impersonated = true
    const activated = await page.request.post('/api/auth/organization/set-active', { headers: authRequestHeaders(baseURL), data: { organizationId } })
    expect(activated.status(), await activated.text()).toBe(200)
    await walk()
  } finally {
    try {
      if (impersonated) {
        const stopped = await page.request.post('/api/auth/admin/stop-impersonating', { headers: authRequestHeaders(baseURL), data: {} })
        expect(stopped.status(), await stopped.text()).toBe(200)
      }
    } finally {
      const restored = await page.request.post('/api/auth/organization/set-active', { headers: authRequestHeaders(baseURL), data: { organizationId: seededTenant('restaurant').organizationId } })
      expect(restored.status(), await restored.text()).toBe(200)
    }
  }
}

async function open(page: Page, path: string) {
  const response = await page.goto(path)
  expect(response?.status()).toBe(200)
}

test.describe('Plan and billing', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!)
  })

  test('a cold Google Calendar connection renders one panel at desktop and drawer widths', async ({ page }, info) => {
    const tenant = seededTenant('restaurant')
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 1200 })
      const url = `/dashboard/${tenant.slug}/integrations/google-calendar`
      const response = await page.goto(url)
      expect(response?.status()).toBe(200)
      const document = await embeddedDashboardDocument(page, await response?.text(), url, 'google-calendar')
      expect(document.title).toBe('Google Calendar sync')
      const panel = page.locator('#dashboard-panel-google-calendar')
      await expect(panel).toHaveCount(1)
      await expect(panel.getByRole('heading', { name: 'Google Calendar sync', exact: true })).toBeVisible()
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`calendar-google-sync-${width}.png`) })
    }
  })

  test('Starter connection plan locks lead the owner to the required plan', async ({ page }, testInfo) => {
    const tenant = seededTenant('lodging')
    const base = `/dashboard/${tenant.slug}`
    const connections = `${base}/integrations`
    const cove = tenant.locations.cove!
    // Starter lists only places already on Google Maps, and none is seeded, so a location's own page is opened from Growth's list, where every location is.
    const studioMaps = `/dashboard/${seededTenant('experience').slug}/integrations/google-maps`
    const aoNang = seededTenant('experience').locations['ao-nang']!
    await page.setViewportSize({ width: WIDTHS[0], height: 1200 })

    const isConnectionsRead = (url: URL) => url.pathname === '/api/dashboard/catalog' && ['integrations', 'integration'].includes(url.searchParams.get('view') ?? '')
    let blockConnections = false
    await page.route(isConnectionsRead, route => blockConnections && route.request().method() === 'GET' ? route.abort('failed') : route.continue())

    // A screen's read in the browser happens on a client navigation: each is opened from the link on the screen before it, with that read refused.
    for (const [from, link, url, panel, title, read] of [
      [`${base}/menu`, page.getByRole('link', { name: 'Connections', exact: true }), connections, '#dashboard-panel-organization-integrations', 'Connections could not be loaded', page.getByRole('link', { name: /Google Maps sync/ })],
      [connections, page.locator('#dashboard-panel-organization-integrations').getByRole('link', { name: /Google Maps sync/ }), `${connections}/google-maps`, '#dashboard-panel-integration-google-maps', 'Google Maps could not be loaded', page.getByRole('link', { name: 'Upgrade to Growth' })],
      [studioMaps, page.locator('#dashboard-panel-integration-google-maps').getByRole('link', { name: aoNang.title }), `${studioMaps}/${aoNang.slug}`, `#dashboard-panel-integration-google-maps-${aoNang.slug}`, 'Google Maps could not be loaded', page.getByRole('heading', { name: 'Find this location on Google Maps', exact: true })],
    ] as const) {
      await open(page, from)
      blockConnections = true
      await link.click()
      await expect(page).toHaveURL(new URL(url, page.url()).href)

      const failure = page.locator(panel).getByRole('alert')
      await expect(failure.getByRole('heading', { name: title, exact: true })).toBeVisible()
      const illustration = failure.locator('img[src="/images/empty-states/error.webp"]')
      await expect(illustration).toBeVisible()
      await expect(illustration).toHaveJSProperty('naturalWidth', 512)
      blockConnections = false
      const [retried] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'GET' && isConnectionsRead(new URL(response.url()))),
        failure.getByRole('button', { name: 'Try again', exact: true }).click(),
      ])
      expect(retried.status()).toBe(200)
      await expect(failure).toHaveCount(0)
      await expect(page.locator(panel).locator(read)).toBeVisible()
    }

    await open(page, `${connections}/google-maps`)
    const maps = page.locator('#dashboard-panel-integration-google-maps')
    await expect(maps.getByText('Google Maps sync is included with Growth', { exact: true })).toBeVisible()
    await expect(maps.getByRole('link', { name: 'Upgrade to Growth' })).toBeVisible()
    const session = await page.request.get('/api/auth/get-session?disableCookieCache=true')
    expect(session.status()).toBe(200)
    expect((await session.json()).user.id).toBe(E2E_ADMIN_ID)
    await saveDashboardFixesEvidence(page, testInfo, 'google-maps-session-800.png')

    await open(page, `${connections}/google-maps/${cove.slug}`)
    const location = page.locator(`#dashboard-panel-integration-google-maps-${cove.slug}`)
    await expect(location.getByRole('link', { name: 'Upgrade to Growth' })).toBeVisible()
    await expect(location.getByText('Find this location on Google Maps', { exact: true })).toHaveCount(0)

    await open(page, connections)
    const vrboRow = page.locator('#dashboard-panel-organization-integrations').getByRole('link', { name: /Vrbo sync/ })
    await vrboRow.scrollIntoViewIfNeeded()
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('vrbo-connections-800.png') })
    await vrboRow.click()
    await expect(page).toHaveURL(new URL(`${connections}/vrbo`, page.url()).href)
    const vrbo = page.locator('#dashboard-panel-integration-vrbo')
    await expect(vrbo.getByRole('heading', { name: 'Vrbo sync', exact: true })).toBeVisible()
    await expect(vrbo.getByRole('link', { name: 'Upgrade to Business' })).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('vrbo-connection-800.png') })

    await open(page, `${connections}/facebook`)
    const facebook = page.locator('#dashboard-panel-integration-facebook')
    await expect(facebook.getByText('Facebook is included with Growth', { exact: true })).toBeVisible()
    await expect(facebook.getByRole('button', { name: 'Connect Facebook' })).toHaveCount(0)
    await facebook.getByRole('link', { name: 'Upgrade to Growth' }).click()
    await expect(page).toHaveURL(new URL(`${base}/billing/upgrade?plan=growth`, page.url()).href)
    const upgrade = page.locator('#dashboard-panel-organization-upgrade')
    await expect(upgrade.getByRole('heading', { name: 'Choose a plan', exact: true })).toBeVisible()
    await expect(upgrade.getByRole('radio', { name: /^Growth\b/ })).toBeChecked()
    await expect(upgrade.getByRole('radio', { name: /^Growth\b/ })).toContainText('$49/mo')
    await expect(upgrade.getByRole('radio', { name: /^Business\b/ })).toContainText('$149/mo')
  })

  test('a Growth owner upgrades to Business in one step', async ({ page, baseURL }) => {
    test.setTimeout(120_000)
    const studio = seededTenant('experience')
    const GROWTH_ID = studio.organizationId
    const GROWTH = `/dashboard/${studio.slug}`
    await asOwner(page, baseURL!, GROWTH_OWNER_ID, GROWTH_ID, async () => {
      // The premise, read from the billing API: Growth on a Stripe subscription this key reads.
      const status = await page.request.get(`/api/billing/status?organization_id=${GROWTH_ID}&include_price=true`)
      expect(status.status(), await status.text()).toBe(200)
      const billing = (await status.json() as { billing: { plan: string; stripeSubscriptionId?: string; status?: string; cancelAtPeriodEnd?: boolean; scheduled_plan?: unknown; subscription_price?: { amount: number; interval: string } } }).billing
      expect(billing).toMatchObject({ plan: 'growth', status: 'active', cancelAtPeriodEnd: false, subscription_price: { amount: 4900, interval: 'month' } })

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 1200 })
        await open(page, `${GROWTH}/billing`)
        const index = page.locator('#dashboard-panel-organization-billing')
        const card = index.getByTestId('dashboard-menu-plan')
        await expect(card).toContainText('Growth')
        await expect(card).toContainText('$49/mo')
        await expect(card).toContainText(/Renews \w{3} \d{1,2}, \d{4}/)
        await expect(index.getByRole('link', { name: 'Upgrade to Business', exact: true })).toHaveAttribute('href', /\/billing\/upgrade$/)
        await expect(index.getByTestId('catalog-homes')).toHaveCount(0)
        await expect(index.getByTestId('catalog-portal')).toContainText('Card, invoices and receipts, cancel')
        await expect(index.getByTestId('catalog-cancel')).toHaveCount(0)

        const upgrade = page.locator('#dashboard-panel-organization-upgrade')
        if (width === 1440) {
          await expect(page).toHaveURL(new URL(`${GROWTH}/billing/upgrade`, baseURL).href)
          await expect(upgrade.getByRole('heading', { name: 'Upgrade to Business', exact: true })).toBeVisible()
        } else {
          await expect(page).toHaveURL(new URL(`${GROWTH}/billing`, baseURL).href)
        }

        await open(page, `${GROWTH}/menu`)
        const billingLink = page.locator('#dashboard-panel-organization-settings').getByRole('link', { name: 'Plan and billing', exact: true })
        const billingDestination = `${GROWTH}/billing/upgrade?pane=beside`
        await expect(billingLink).toHaveAttribute('href', billingDestination)
        await billingLink.click()
        await expect(page).toHaveURL(new URL(billingDestination, baseURL).href)
        if (width === WIDTHS[0]) {
          await expect(upgrade).toBeHidden()
          await index.getByRole('link', { name: 'Upgrade to Business', exact: true }).click()
          await expect(page).toHaveURL(new URL(`${GROWTH}/billing/upgrade`, baseURL).href)
        }
        await expect(upgrade.getByRole('heading', { name: 'Upgrade to Business', exact: true })).toBeVisible()
        await expect(upgrade.getByText('$149 per month. This upgrade applies immediately. Blawby calculates any prorated charge for the rest of your billing period.', { exact: true })).toBeVisible()
        // The four things Business adds and the action; the services are bought from their own introductions.
        await expect(upgrade.locator('[data-testid^="catalog-"]')).toHaveCount(5)
        await expect(upgrade.getByTestId('catalog-payments')).toContainText('1.4% per payment, plus processing fees')
        await expect(upgrade.getByTestId('catalog-payments')).toContainText('Online payments and direct stay booking')
        await expect(upgrade.getByTestId('catalog-google-ads')).toContainText('Google Ads campaigns')
        await expect(upgrade.getByTestId('catalog-calendar-sync')).toContainText('Google Calendar sync')
        await expect(upgrade.getByTestId('catalog-airbnb-sync')).toContainText('Airbnb sync')
        await expect(upgrade.getByTestId('catalog-ios')).toHaveCount(0)
        await expect(upgrade.getByTestId('catalog-messaging')).toHaveCount(0)
        await expect(upgrade.getByRole('button', { name: 'Agree and upgrade to Business', exact: true })).toBeEnabled()
        await expect(upgrade.getByRole('radio')).toHaveCount(0)
      }

      // Continue records the upgrade intent, then asks Better Auth to change this organization's
      // subscription. Both answer at the test boundary without reaching Stripe: the intent writes
      // analytics metadata onto the shared test-mode subscription and customer, and Better Auth would
      // swap their prices. A refusal, not an abort, because Better Auth's client retries a failed request.
      const intents: Array<Record<string, unknown>> = []
      const upgradeRequests: Array<Record<string, unknown>> = []
      await page.route('**/api/billing/analytics-intent**', async (route) => {
        intents.push(route.request().postDataJSON() as Record<string, unknown>)
        await route.fulfill({ json: { success: true, intent_id: 'e2e-boundary' } })
      })
      await page.route('**/api/auth/subscription/upgrade**', async (route) => {
        upgradeRequests.push(route.request().postDataJSON() as Record<string, unknown>)
        await route.fulfill({ status: 400, json: { message: 'Stopped at the test boundary', code: 'E2E_BOUNDARY' } })
      })
      await open(page, `${GROWTH}/billing/upgrade`)
      const upgrade = page.locator('#dashboard-panel-organization-upgrade')
      await upgrade.getByRole('button', { name: 'Agree and upgrade to Business', exact: true }).click()
      await expect(upgrade.getByRole('alert').getByText('Stopped at the test boundary')).toBeVisible()
      expect(intents).toHaveLength(1)
      expect(intents[0]).toMatchObject({ organizationId: GROWTH_ID, subscriptionId: billing.stripeSubscriptionId, action: 'upgrade', effectiveTiming: 'immediate' })
      expect(upgradeRequests).toHaveLength(1)
      expect(upgradeRequests[0]).toMatchObject({ plan: 'business', referenceId: GROWTH_ID, customerType: 'organization', subscriptionId: billing.stripeSubscriptionId })
      // The owner comes back to Plan and billing: the upgrade leaf no longer applies once the plan is Business.
      expect(upgradeRequests[0]).toMatchObject({ returnUrl: new URL(`${GROWTH}/billing`, baseURL).toString(), successUrl: new URL(`${GROWTH}/billing?success=true&plan=business`, baseURL).toString() })
      // The organization is still on Growth.
      const unchanged = await page.request.get(`/api/billing/status?organization_id=${GROWTH_ID}`)
      expect((await unchanged.json() as { billing: { plan: string } }).billing.plan).toBe('growth')
    })
  })

  test('pricing continues an upgrade and leaves a downgrade for review', async ({ page, baseURL }) => {
    const studio = seededTenant('experience')
    const restaurant = seededTenant('restaurant')
    const upgrades: unknown[] = []
    const intents: unknown[] = []
    await page.route('**/api/billing/analytics-intent**', async route => {
      intents.push(route.request().postDataJSON())
      await route.fulfill({ json: { success: true, intent_id: 'e2e-pricing-boundary' } })
    })
    await page.route('**/api/auth/subscription/upgrade**', async route => {
      upgrades.push(route.request().postDataJSON())
      await route.fulfill({ status: 400, json: { message: 'Stopped at the test boundary', code: 'E2E_BOUNDARY' } })
    })
    await asOwner(page, baseURL!, GROWTH_OWNER_ID, studio.organizationId, async () => {
      const billing = `/dashboard/${studio.slug}/billing`
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await open(page, `${billing}?checkout=business`)
        await expect(page).toHaveURL(url => url.pathname === `${billing}/upgrade`)
        const leaf = page.locator('#dashboard-panel-organization-upgrade')
        await expect(leaf.getByRole('heading', { name: 'Upgrade to Business', exact: true })).toBeVisible()
        await expect(leaf.getByRole('alert').getByText('Stopped at the test boundary')).toBeVisible()
      }
      expect(upgrades).toHaveLength(2)
      for (const upgrade of upgrades) {
        expect(upgrade).toMatchObject({ plan: 'business', referenceId: studio.organizationId, customerType: 'organization' })
      }
      expect(intents).toHaveLength(2)
      for (const intent of intents) expect(intent).toMatchObject({ organizationId: studio.organizationId, action: 'upgrade', effectiveTiming: 'immediate' })
    })
    await asOwner(page, baseURL!, 'user-e2e-demo-owner', restaurant.organizationId, async () => {
      const billing = `/dashboard/${restaurant.slug}/billing`
      const destination = `${billing}?checkout=growth`
      const response = await page.goto(destination)
      expect(response?.status()).toBe(200)
      const doc = await embeddedDashboardDocument(page, await response?.text(), destination, 'organization-billing')
      expect(doc.auto_action).toBeUndefined()
      expect(doc.redirect_to).toBeUndefined()
      expect(doc.auto_open).toBeUndefined()
      await expect(page).toHaveURL(new URL(destination, baseURL).href)
      const card = page.getByTestId('dashboard-menu-plan')
      await expect(card).toContainText('Business')
      await card.getByRole('link', { name: 'Change plan', exact: true }).click()
      await expect(page).toHaveURL(new URL(`${billing}/change`, baseURL).href)
      await expect(page.locator('#dashboard-panel-organization-change-plan').getByRole('button', { name: 'Change to Growth', exact: true })).toBeEnabled()
      expect(upgrades).toHaveLength(2)
      expect(intents).toHaveLength(2)
    })
  })

  test('the Menu offer opens its introduction, leads to the next step and comes back', async ({ page, baseURL }, info) => {
    test.setTimeout(180_000)
    const lodging = seededTenant('lodging')
    const restaurant = seededTenant('restaurant')
    const agency = seededTenant('agency')
    const picture = (at: Page, testInfo: TestInfo, name: string) => at.screenshot({ animations: 'disabled', path: testInfo.outputPath(`upsell-${name}.png`) })
    const sheet = page.getByRole('dialog')
    const at = (path: string) => new URL(path, baseURL).href
    await page.setViewportSize({ width: 375, height: 1200 })

    // Free plan: the introduction leads to Business, and Stripe's checkout leads back into payment setup.
    await loginAs(page.request, baseURL!, undefined, lodging.organizationId)
    const cove = `/dashboard/${lodging.slug}`
    await open(page, `${cove}/menu`)
    const cards = page.locator('#dashboard-panel-organization-settings [data-testid^="dashboard-menu-"]')
    const payments = page.getByTestId('dashboard-menu-payments')
    await expect(payments).toContainText('Blawby Payments')
    await expect(payments).toContainText('Guests pay on your website when they book.')
    const order = await cards.evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')))
    expect(order.indexOf('dashboard-menu-payments')).toBeLessThan(order.indexOf('dashboard-menu-add-listing'))
    await picture(page, info, 'menu-payments-375')
    await payments.click()
    await expect(page).toHaveURL(at(`${cove}/billing/payments?from=menu`))
    await expect(sheet.getByRole('heading', { name: 'Blawby Payments', exact: true })).toBeVisible()
    await expect(sheet.getByText('1.4% per payment, plus processing fees', { exact: true })).toBeVisible()
    await expect(sheet.getByText('Part of Business, $149 per month, plus $4 per home per month.', { exact: true })).toBeVisible()
    await expect(sheet.getByTestId('catalog-artwork').locator('img')).toHaveJSProperty('naturalWidth', 1024)
    await picture(page, info, 'intro-payments-375')
    await sheet.getByTestId('dashboard-navbar-close').click()
    await expect(page).toHaveURL(at(`${cove}/menu`))
    await payments.click()
    await sheet.getByRole('link', { name: 'Set up payments', exact: true }).click()
    const upgradePath = `${cove}/billing/upgrade?service=payments&from=menu`
    await expect(page).toHaveURL(at(upgradePath))
    await expect(sheet.getByRole('heading', { name: 'Upgrade to Business', exact: true })).toBeVisible()
    // A step goes back to the introduction; only the introduction closes.
    await expect(sheet.getByTestId('dashboard-navbar-close')).toHaveCount(0)
    await sheet.getByTestId('dashboard-navbar-back').click()
    await expect(page).toHaveURL(at(`${cove}/billing/payments?from=menu`))
    await sheet.getByRole('link', { name: 'Set up payments', exact: true }).click()
    await expect(sheet.getByRole('heading', { name: 'Upgrade to Business', exact: true })).toBeVisible()
    await expect(sheet.getByText('$149 per month, plus $4 per home per month. Stripe shows the total before you pay.', { exact: true })).toBeVisible()
    await picture(page, info, 'upgrade-375')
    const checkouts: unknown[] = []
    await page.route('**/api/billing/analytics-intent**', route => route.fulfill({ json: { success: true, intent_id: 'e2e-upsell-boundary' } }))
    await page.route('**/api/auth/subscription/upgrade**', async route => {
      checkouts.push(route.request().postDataJSON())
      await route.fulfill({ status: 400, json: { message: 'Stopped at the test boundary', code: 'E2E_BOUNDARY' } })
    })
    await sheet.getByRole('button', { name: 'Continue to Stripe', exact: true }).click()
    await expect(sheet.getByRole('alert').getByText('Stopped at the test boundary')).toBeVisible()
    expect(checkouts).toHaveLength(1)
    expect(checkouts[0]).toMatchObject({ plan: 'business', referenceId: lodging.organizationId,
      successUrl: at(`${cove}/payments/payout-method?from=menu&success=true&plan=business`), cancelUrl: at(`${upgradePath}&canceled=true`) })

    // Business plan, its Stripe account under review (the seed stores it): nothing to press but Done, which goes back to the page as it was, and still offered.
    await loginAs(page.request, baseURL!, undefined, restaurant.organizationId)
    const ember = `/dashboard/${restaurant.slug}`
    await open(page, `${ember}/insights?days=30`)
    const opportunity = page.getByRole('link', { name: /Blawby Payments/ })
    await expect(opportunity).toContainText('We’re reviewing your business information.')
    await picture(page, info, 'opportunity-375')
    await opportunity.click()
    await expect(page).toHaveURL(at(`${ember}/billing/payments?from=insights%3Fdays%3D30`))
    await expect(sheet.getByText('Part of Business, $149 per month.', { exact: true })).toBeVisible()
    await sheet.getByRole('link', { name: 'How you get paid', exact: true }).click()
    await expect(sheet.getByText('We’re reviewing your business information.', { exact: true })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Continue setup', exact: true })).toHaveCount(0)
    await picture(page, info, 'review-375')
    await sheet.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(page).toHaveURL(at(`${ember}/insights?days=30`))
    // Stripe returns to Payments, which opens the same sheet over the Menu setup started from.
    for (const viewport of [{ width: 1280, height: 1100 }, { width: 375, height: 1200 }]) {
      await page.setViewportSize(viewport)
      await open(page, `${ember}/payments?tab=payouts&stripe_connect=returned&from=menu`)
      await expect(sheet.getByText('We’re reviewing your business information.', { exact: true })).toBeVisible()
      await picture(page, info, `return-${viewport.width}`)
      await sheet.getByRole('button', { name: 'Done', exact: true }).click()
      await expect(page).toHaveURL(at(`${ember}/menu`))
      await expect(payments).toContainText('We’re reviewing your business information.')
    }

    await loginAs(page.request, baseURL!, undefined, agency.organizationId)
    const agencyRoot = `/dashboard/${agency.slug}`
    const blog = `${agencyRoot}/website/blog`
    const catalog = `${agencyRoot}/products`
    await open(page, blog)
    const blogPanel = page.locator('#dashboard-panel-organization-blog')
    const emptyBlog = blogPanel.getByRole('heading', { name: 'No posts yet', exact: true })
    await expect(emptyBlog).toBeVisible()
    await expect(blogPanel.getByRole('link', { name: 'Write a post', exact: true })).toHaveAttribute('href', `${blog}/new`)
    const timeOrigin = await page.evaluate(() => performance.timeOrigin)
    await page.getByTestId('dashboard-nav').locator(`a[href="${catalog}"]`).click()
    await expect(page).toHaveURL(at(catalog))
    const catalogPanel = page.locator('#dashboard-panel-catalog')
    await expect(catalogPanel.getByRole('heading', { name: 'No offerings yet', exact: true })).toBeVisible()
    await expect(catalogPanel.getByTestId(/^(dashboard-action-add(-home)?|empty-action)$/)).toHaveCount(0)
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin)
    await page.goBack({ waitUntil: 'commit' })
    await expect(page).toHaveURL(at(blog))
    await expect(emptyBlog).toBeVisible()
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin)

    // An agency takes no payment on its website, so managed ads is its first offer.
    await open(page, `${agencyRoot}/menu`)
    const ads = page.getByTestId('dashboard-menu-managed-ads')
    await expect(ads).toContainText('Chris hand-manages your campaigns and meets with you weekly.')
    await expect(payments).toHaveCount(0)
    await expect(page.locator('#dashboard-panel-organization-settings').getByRole('link', { name: 'Payments', exact: true })).toHaveCount(0)
    await expect(ads.locator('img')).not.toHaveJSProperty('naturalWidth', 0)
    await picture(page, info, 'menu-managed-ads-375')
    await ads.click()
    await expect(page).toHaveURL(at(`/dashboard/${agency.slug}/billing/managed-ads?from=menu`))
    // Connecting Google Ads is free, so it comes before the plan.
    await expect(sheet.getByRole('link', { name: 'Connect Google Ads', exact: true })).toHaveAttribute('href', `/dashboard/${agency.slug}/integrations/google-ads?service=managed-ads&from=menu`)

    // The services' introductions, with the step a business on Business has next.
    await loginAs(page.request, baseURL!, undefined, restaurant.organizationId)
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: width === 375 ? 1200 : 1100 })
      await open(page, `${ember}/billing/managed-ads?from=menu`)
      await expect(sheet.getByText('10% of monthly ad spend', { exact: true })).toBeVisible()
      await expect(sheet.getByText('Billed at the end of each month on your Business subscription. Connecting Google Ads and reading its results in Insights is free.', { exact: true })).toBeVisible()
      await expect(sheet.getByRole('link', { name: 'Connect Google Ads', exact: true })).toHaveAttribute('href', `${ember}/integrations/google-ads?service=managed-ads&from=menu`)
      await expect(sheet.getByTestId('catalog-artwork').locator('img')).toHaveJSProperty('naturalWidth', 1024)
      await picture(page, info, `intro-managed-ads-${width}`)
      await open(page, `${ember}/billing/strategy?from=menu`)
      await expect(sheet.getByText('$2,000 per month', { exact: true })).toBeVisible()
      await expect(sheet.getByText('Julia maps what your diners search for and where you can win.', { exact: true })).toBeVisible()
      await expect(sheet.getByRole('button', { name: 'Agree and turn on', exact: true })).toBeEnabled()
      await expect(sheet.getByTestId('catalog-artwork').locator('img')).toHaveJSProperty('naturalWidth', 1024)
      await picture(page, info, `intro-strategy-${width}`)
    }
    // On a wide page the introduction stands in the middle, over the Menu it was opened from.
    const box = (await sheet.boundingBox())!
    expect(box.width).toBe(576)
    expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThan(1)
    expect(Math.abs(box.y + box.height / 2 - 550)).toBeLessThan(1)
    await expect(payments).toBeVisible()
    await open(page, `${ember}/billing/payments?from=menu`)
    await expect(sheet.getByTestId('catalog-artwork').locator('img')).toHaveJSProperty('naturalWidth', 1024)
    await picture(page, info, 'intro-payments-1280')
    await open(page, `${ember}/insights`)
    await expect(opportunity).toBeVisible()
    await picture(page, info, 'opportunity-1280')
    await open(page, `${ember}/menu`)
    await expect(payments.locator('img')).not.toHaveJSProperty('naturalWidth', 0)
    await picture(page, info, 'menu-payments-1280')
  })

  test('a Growth owner opens the Stripe customer portal', async ({ page, baseURL }) => {
    test.setTimeout(120_000)
    const studio = seededTenant('experience')
    const GROWTH_ID = studio.organizationId
    const GROWTH = `/dashboard/${studio.slug}`
    await asOwner(page, baseURL!, GROWTH_OWNER_ID, GROWTH_ID, async () => {
      // The premise, read from the billing API: Growth on a Stripe subscription this key reads.
      const status = await page.request.get(`/api/billing/status?organization_id=${GROWTH_ID}&include_price=true`)
      expect(status.status(), await status.text()).toBe(200)
      const billing = (await status.json() as { billing: { plan: string; stripeSubscriptionId?: string; status?: string; cancelAtPeriodEnd?: boolean; scheduled_plan?: unknown; subscription_price?: { amount: number; interval: string } } }).billing
      expect(billing).toMatchObject({ plan: 'growth', status: 'active', cancelAtPeriodEnd: false, subscription_price: { amount: 4900, interval: 'month' } })

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 1200 })
        await open(page, `${GROWTH}/billing`)
        const index = page.locator('#dashboard-panel-organization-billing')
        const card = index.getByTestId('dashboard-menu-plan')
        await expect(card).toContainText('Growth')
        await expect(card).toContainText('$49/mo')
        await expect(card).toContainText(/Renews \w{3} \d{1,2}, \d{4}/)
        await expect(card.getByRole('link', { name: 'Upgrade to Business', exact: true })).toHaveAttribute('href', /\/billing\/upgrade$/)
        await expect(index.getByTestId('catalog-homes')).toHaveCount(0)
        await expect(index.getByTestId('catalog-portal')).toContainText('Card, invoices and receipts, cancel')
        await expect(index.getByTestId('catalog-cancel')).toHaveCount(0)
        await expect(index.getByTestId('dashboard-menu-managed-ads')).toContainText('Chris hand-manages your campaigns and meets with you weekly.')
        await expect(index.getByTestId('dashboard-menu-strategy')).toContainText('Julia leads your SEO strategy and meets with you weekly.')
      }

      // Better Auth creates a real test-mode portal session for the seeded subscription.
      // Stop at the hosted address to leave the provider's settings untouched.
      await page.route('https://billing.stripe.com/**', route => route.fulfill({ status: 200, body: 'Stripe customer portal', contentType: 'text/plain' }))
      const returnTo = new URL(`${GROWTH}/billing/upgrade`, baseURL).href
      await expect(page).toHaveURL(returnTo)
      const hosted = page.waitForRequest(request => new URL(request.url()).origin === 'https://billing.stripe.com')
      const portal = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/auth/subscription/billing-portal')
      await page.getByTestId('catalog-portal').click()
      const response = await portal
      expect(response.status()).toBe(200)
      expect(response.request().postDataJSON()).toMatchObject({ referenceId: GROWTH_ID, customerType: 'organization' })
      const { returnUrl } = response.request().postDataJSON() as { returnUrl: string }
      expect(returnUrl).toBe(returnTo)
      await expect(page).toHaveURL((await hosted).url())
      await expect(page.getByText('Stripe customer portal', { exact: true })).toBeVisible()

      const unchanged = await page.request.get(`${baseURL}/api/billing/status?organization_id=${GROWTH_ID}`)
      expect((await unchanged.json() as { billing: { plan: string } }).billing.plan).toBe('growth')
    })
  })
})
