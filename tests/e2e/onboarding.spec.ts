import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { dismissPreviewToolbar, captureWholePage } from './helpers'
import { loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'
import { localSql, readLocalTenant } from './test-env'
import { formatMinorAmount } from '../../shared/prices'
import { PLATFORM_THEME_STORAGE_KEY } from '../../shared/platform-theme'
import { starterPalette } from '../../shared/site-palette'
import { getOptimalForeground, hexToRgb } from '../../utils/color-utils'
import { WEBSITE_ONBOARDING_EXIT_PATH } from '../../shared/onboarding-flow'
import type { Product } from '../../server/types/products'

// The manual-name path of the new-site flow, driven the way an owner drives it:
// the server's setup form, one question at a time, each advanced by its own
// Next button; activation committing a private site in a new organization;
// and a real tenant preview on Today.
// The owner then publishes from Today.
//
// Another tenant already holds an organization-wide collection with the slug
// this owner's menu section takes. A collection slug is unique within its
// organization, so the new site gets the same slug for its own section rather
// than failing to save it.
// Ember & Slice holds the organization-wide collection the new site's section shares a slug with.
const otherTenantId = () => seededTenant('restaurant').organizationId
let otherTenant: { owner: APIRequestContext; collectionId: string } | null = null

// A stopped run can leave a pending site on the shared wizard account.
async function startWebsiteSetup(request: APIRequestContext, baseURL: string) {
  await loginAs(request, baseURL, 'user-e2e-onboarding-wizard')
  const discarded = await request.delete('/api/dashboard/onboarding/drafts/active')
  expect(discarded.status(), await discarded.text()).toBe(200)
}

/** What the owner reads when their draft was saved elsewhere while the form was open. */
const DRAFT_CHANGED = 'This form changed while you were filling it in. Check your answers below, then send it again.'

test.afterEach(async () => {
  if (!otherTenant) return
  const { owner, collectionId } = otherTenant
  otherTenant = null
  const removed = await owner.delete(`/api/editor/organizations/${otherTenantId()}/collections/${collectionId}`)
  expect(removed.status(), await removed.text()).toBe(200)
  await owner.dispose()
})

// These set up websites on one account, whose single draft each of them replaces, so they take turns.
test.describe.configure({ mode: 'default' })

test('Android lists the agency workspace from its first release', async ({ request, baseURL }) => {
  await loginAs(request, baseURL!)
  const response = await request.get('/api/account/organizations?onboarding_status=active', {
    headers: { 'X-Blawby-App-Platform': 'android', 'X-Blawby-App-Version': '1.0 (1)' },
  })
  expect(response.status(), await response.text()).toBe(200)
  expect((await response.json()).organizations).toContainEqual(expect.objectContaining({
    id: seededTenant('agency').organizationId, workspace: expect.objectContaining({ label: 'Agency' }),
  }))
})

/** A setup step as a person sees it once it has arrived: its buttons are off while it slides in and while its answers are checked. */
async function captureStep(page: Page, path: string) {
  await expect(page.getByRole('button', { name: /^(Exit|Save & exit)$/ })).toBeEnabled()
  await captureWholePage(page, path)
}

test('a new owner builds a draft and creates a site through the routed flow', async ({ page, request, baseURL, browser, playwright }, info) => {
  test.setTimeout(60_000)
  const owner = await playwright.request.newContext({ baseURL })
  await loginAs(owner, baseURL!, 'user-e2e-kikuzuki-owner')
  const held = await owner.post(`/api/editor/organizations/${otherTenantId()}/collections`, { data: { name: 'Small plates' } })
  expect(held.status(), await held.text()).toBe(201)
  const heldCollection = (await held.json() as { collection: { id: string; slug: string; location_id: string | null } }).collection
  otherTenant = { owner, collectionId: heldCollection.id }
  expect(heldCollection).toMatchObject({ slug: 'small-plates', location_id: null })

  await dismissPreviewToolbar(page)
  await startWebsiteSetup(page.request, baseURL!)

  const name = `E2E Wizard ${Date.now().toString(36)}`

  // Restaurant setup has six steps when the reader picks a zone and five when the country sets it.
  const step = (position: number, total = 6) => page.getByRole('progressbar', { name: 'Setup progress' })
    .and(page.locator(`[aria-valuenow="${position}"][aria-valuemax="${total}"][aria-valuetext="Step ${position} of ${total}"]`))
  const advance = async (label: string, next: number, total = 6) => {
    await page.getByRole('button', { name: label, exact: true }).click()
    await expect(step(next, total)).toBeVisible()
  }
  const choice = (name: string | RegExp) => page.getByRole('radio', { name, exact: typeof name === 'string' })
  // A select field shows its chosen label and opens its list of options.
  const select = (name: string) => page.getByRole('combobox', { name, exact: true })
  const pick = async (name: string, option: string | RegExp) => {
    await select(name).click()
    await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click()
  }

  await page.goto('/dashboard/onboarding')

  await expect(step(1)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Exit', exact: true })).toBeEnabled()
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await expect(next).toBeDisabled()
  await expect(page.getByText('This field is required', { exact: true })).toHaveCount(0)
  await expect(step(1)).toBeVisible()
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
  const viewport = page.viewportSize()!
  const capture = async (name: string) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await captureStep(page, info.outputPath(`account-setup-website-${name}-375.png`))
    await page.setViewportSize(viewport)
  }
  await capture('type')
  await choice('Restaurant, café or bar').click()
  await expect(choice('Restaurant, café or bar')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(1)
  // The type cards are words only: the one drawing is the check on the chosen card.
  await expect(page.getByRole('radio', { checked: false }).locator('svg, img')).toHaveCount(0)
  await expect(next).toBeEnabled()

  const exitSetup = async () => {
    await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
    await expect(page).toHaveURL(`${baseURL}${WEBSITE_ONBOARDING_EXIT_PATH}`)
  }
  const continueSetup = async (next: number, total = 6) => {
    const action = page.getByRole('link', { name: 'Continue website setup', exact: true })
    await expect(action).toHaveAttribute('href', /^\/dashboard\/onboarding(?:\?|$)/)
    await action.click()
    await expect(step(next, total)).toBeVisible()
  }
  await exitSetup()
  const typeDraft = await page.request.get('/api/dashboard/onboarding/drafts/active')
  expect(typeDraft.status(), await typeDraft.text()).toBe(200)
  expect(await typeDraft.json()).toMatchObject({
    draft: { vertical: 'restaurant', organization_id: null, paused_step: 'type' },
    resume_action: { label: 'Continue website setup', to: '/dashboard/onboarding' },
  })
  const personal = await page.context().newPage()
  await personal.goto('/dashboard/account')
  await expect(personal.locator('#account-today').getByRole('link', { name: 'Continue website setup' })).toHaveCount(0)
  await personal.close()
  const signedInAgain = await page.request.get('/api/post-login', { maxRedirects: 0 })
  expect(signedInAgain.status()).toBe(302)
  expect(signedInAgain.headers().location).toBe(WEBSITE_ONBOARDING_EXIT_PATH)
  const personalMenu = '/dashboard/account/menu'
  await page.goto(personalMenu)
  await continueSetup(1)
  await expect(choice('Restaurant, café or bar')).toHaveAttribute('aria-checked', 'true')
  await advance('Next', 2)
  await page.reload()
  await expect(step(1)).toBeVisible()
  await advance('Next', 2)
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  await expect(page).toHaveURL(`${baseURL}${personalMenu}`)
  await page.goto(WEBSITE_ONBOARDING_EXIT_PATH)
  await continueSetup(2)

  const placesRequests: string[] = []
  page.on('request', (sent) => {
    if (sent.url().includes('/api/dashboard/google-places/')) placesRequests.push(sent.url())
  })
  // The address follows the name as it is typed; one another website has becomes the next free one, and neither can be edited.
  const address = page.getByTestId('website-address')
  const siteHost = new URL(baseURL!).host
  const taken = seededTenant('restaurant').slug
  await page.getByRole('textbox', { name: 'Business name' }).fill(taken.replaceAll('-', ' '))
  await expect(address).toHaveText(`${taken}-2.${siteHost}`)
  await capture('name-taken')
  await expect(page.getByRole('textbox', { name: 'Website address' })).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Business name' }).fill(name)
  const derived = name.toLowerCase().replaceAll(' ', '-')
  await expect(address).toHaveText(`${derived}.${siteHost}`)
  // The step asks one thing.
  await expect(page.getByRole('textbox')).toHaveCount(1)
  await expect(page.getByRole('textbox', { name: 'Business name' })).toHaveValue(name)
  await exitSetup()
  await continueSetup(2)
  await expect(page.getByRole('textbox', { name: 'Business name' })).toHaveValue(name)
  await advance('Next', 3)

  // A country is required, while the street and city can stay empty.
  await expect(next).toBeDisabled()
  await expect(page.getByText('This field is required', { exact: true })).toHaveCount(0)
  await expect(step(3)).toBeVisible()
  // With no address yet only the search shows; entering it manually opens the address under it.
  await expect(page.getByRole('heading', { name: 'Confirm your address', exact: true })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Street address' })).toHaveCount(0)
  await page.setViewportSize({ width: 375, height: 900 })
  await captureStep(page, info.outputPath('account-setup-business-address-new-375.png'))
  await page.setViewportSize(viewport)
  await page.getByRole('searchbox', { name: 'Enter your address', exact: true }).fill('Ao')
  await page.getByRole('button', { name: 'Enter address manually', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Confirm your address', exact: true })).toBeVisible()
  await expect(next).toBeDisabled()
  await pick('Country / region', 'Thailand')
  await expect(select('Country / region')).toHaveText('Thailand')
  await expect(next).toBeEnabled()
  await page.getByRole('textbox', { name: 'City or town' }).fill('Ao Nang')
  await page.setViewportSize({ width: 375, height: 900 })
  await captureStep(page, info.outputPath('account-setup-business-address-thailand-375.png'))
  await page.setViewportSize(viewport)
  await exitSetup()
  await continueSetup(3, 5)
  await expect(select('Country / region')).toHaveText('Thailand')
  await expect(page.getByRole('textbox', { name: 'City or town' })).toHaveValue('Ao Nang')
  await advance('Next', 4, 5)
  await expect(choice('English')).toBeVisible()
  await expect(page.getByRole('radio', { checked: false }).locator('svg, img')).toHaveCount(0)
  await expect(select('Time zone')).toHaveCount(0)
  await advance('Back', 3, 5)
  // A business picked from Google Maps fills the address. Edited by hand, the address is no longer that listing's, so the draft saved below imports nothing from it.
  await page.route('**/api/dashboard/google-places/autocomplete', route => route.fulfill({ json: { suggestions: [{ google_place_id: 'mall', name: 'Harbour Mall', address_label: 'Krabi', business: true }] } }))
  await page.route('**/api/dashboard/google-places/details', route => route.fulfill({ json: { address: null, address_area: { regionCode: 'TH', locality: 'Krabi', administrativeArea: 'Krabi Province' }, timezone: 'Asia/Bangkok' } }))
  await page.getByRole('searchbox', { name: 'Enter your address', exact: true }).fill('Harbour Mall')
  await page.getByRole('button', { name: 'Harbour Mall Krabi', exact: true }).click()
  await expect(page.getByText('This result has no street address. Choose another result or enter it manually.', { exact: true })).toBeVisible()
  await expect(select('Country / region')).toHaveText('Thailand')
  await expect(page.getByRole('textbox', { name: 'Street address' })).toHaveValue('')
  await expect(page.getByRole('textbox', { name: 'City or town' })).toHaveValue('Krabi')
  await expect(page.getByRole('textbox', { name: 'Province or region' })).toHaveValue('Krabi Province')
  await page.getByRole('textbox', { name: 'City or town' }).clear()
  await pick('Country / region', 'United States')
  await advance('Next', 4)
  await expect(next).toBeDisabled()
  await expect(page.getByText('This field is required', { exact: true })).toHaveCount(0)
  await expect(step(4)).toBeVisible()
  // A country with several time zones proposes none, and never the device's.
  await expect(select('Time zone')).not.toHaveText(/GMT/)
  await capture('timezone')
  await pick('Time zone', /Los Angeles/)
  await expect(next).toBeEnabled()
  await advance('Next', 5)
  await advance('Back', 4)
  await expect(select('Time zone')).toHaveText(/Los Angeles/)
  await advance('Next', 5)
  await choice('English').click()
  await advance('Next', 6)
  await expect(select('Pricing currency')).toHaveText('US Dollar (USD)')
  await pick('Pricing currency', 'Thai Baht (THB)')
  await expect(select('Pricing currency')).toHaveText('Thai Baht (THB)')
  await expect(page.locator('iframe[title="Site preview"]')).toHaveCount(0)

  await exitSetup()
  const saved = await page.request.get('/api/dashboard/onboarding/drafts/active')
  expect(saved.status(), await saved.text()).toBe(200)
  const initialDraft = (await saved.json() as { draft: { draft_id: string; organization_id: string; updated_at: string; subdomain_candidate: string } }).draft
  const subdomain = initialDraft.subdomain_candidate
  expect(subdomain).toBe(derived)
  expect(initialDraft).toMatchObject({
    source_type: 'manual', google_place_id: null,
    details: { name, currency: 'THB', timezone: 'America/Los_Angeles', country: 'US', street_address: null },
  })
  const nativeWorkspaces = await page.request.get('/api/account/organizations?onboarding_status=active')
  expect(nativeWorkspaces.status()).toBe(200)
  expect((await nativeWorkspaces.json()).organizations).not.toContainEqual(expect.objectContaining({ id: initialDraft.organization_id }))
  const pendingLocations = await page.request.get('/api/dashboard/locations', { params: { org: subdomain, organization: 'true', status: 'all' } })
  expect(pendingLocations.status(), await pendingLocations.text()).toBe(200)
  expect(await pendingLocations.json()).toMatchObject({ title: 'Locations', can_create: false })
  const draftDestination = await page.request.get('/api/post-login?format=json', { maxRedirects: 0 })
  expect(draftDestination.status()).toBe(200)
  expect(await draftDestination.json()).toEqual({ destination: WEBSITE_ONBOARDING_EXIT_PATH })
  expect(draftDestination.headers()).toMatchObject({
    'x-d1-round-trip-count': '1',
    'x-d1-batch-count': '1',
    'x-d1-single-count': '0',
  })
  const webDraftDestination = await page.request.get('/api/post-login', { maxRedirects: 0 })
  expect(webDraftDestination.status()).toBe(302)
  expect(webDraftDestination.headers().location).toBe(WEBSITE_ONBOARDING_EXIT_PATH)
  const anonymousPreview = await readLocalTenant(request, subdomain, '/')
  expect(anonymousPreview.status()).toBe(404)

  const pendingWebsite = `/dashboard/${subdomain}/website/preferences`
  const pendingSettings = `/api/dashboard/settings?org=${subdomain}`
  const refusedPublication = await page.request.patch(pendingSettings, { data: { status: 'active' } })
  expect(refusedPublication.status()).toBe(409)
  expect(await refusedPublication.json()).toEqual({ error: 'Finish setting up your website before publishing.' })
  expect(await (await page.request.get(pendingSettings)).json()).toMatchObject({
    settings: { public_url: null, display: { status_label: 'Setup isn’t finished' } },
  })
  expect((await readLocalTenant(request, subdomain, '/')).status()).toBe(404)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(pendingWebsite)
  await expect(page.getByTestId('catalog-domains')).toContainText('Setup isn’t finished')
  await captureWholePage(page, info.outputPath('website-unfinished-preferences-375.png'))
  await page.goto(`${pendingWebsite}/status`)
  await expect(page.getByRole('heading', { name: 'Setup isn’t finished', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Make public', exact: true })).toHaveCount(0)
  await captureWholePage(page, info.outputPath('website-unfinished-status-375.png'))
  await page.setViewportSize(viewport)
  await page.getByRole('link', { name: 'Continue website setup', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === '/dashboard/onboarding' && url.searchParams.get('draft') === initialDraft.draft_id)
  await expect(step(6)).toBeVisible()
  const competingSave = await page.request.post('/api/dashboard/onboarding/drafts/active', {
    data: {
      draft_id: initialDraft.draft_id, updated_at: initialDraft.updated_at, details: { phone: '+66821234567' },
      brand_draft: { palette_starter: 'forest', font_preset: 'lora', hero_headline: 'Fresh from the Andaman, every morning' },
      products: [{ name: 'Grilled squid', category: 'Small plates', unit_amount: 18000 }],
    },
  })
  expect(competingSave.status(), await competingSave.text()).toBe(200)
  const competingRevision = (await competingSave.json() as { updated_at: string }).updated_at
  const failedExitResponse = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/dashboard/onboarding/step')
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  const failedExit = await failedExitResponse
  expect(failedExit.status(), await failedExit.text()).toBe(409)
  await expect(page.getByText(DRAFT_CHANGED, { exact: true })).toBeVisible()
  await expect(step(6)).toBeVisible()
  const newerDraft = await page.request.get('/api/dashboard/onboarding/drafts/active')
  expect(newerDraft.status(), await newerDraft.text()).toBe(200)
  expect((await newerDraft.json() as { draft: unknown }).draft).toMatchObject({
    draft_id: initialDraft.draft_id, organization_id: initialDraft.organization_id, updated_at: competingRevision,
    details: { name, phone: '+66821234567', currency: 'THB', timezone: 'America/Los_Angeles' },
  })

  await page.reload()
  await expect(step(6)).toBeVisible()
  // The connection drops once the business exists: pressing Finish again opens that business, and so does reopening the page.
  const setup = page.url()
  let finished: () => void
  const answered = new Promise<void>((resolve) => { finished = resolve })
  await page.route('**/api/dashboard/onboarding/step', async (route) => {
    const response = await route.fetch()
    expect(response.status(), await response.text()).toBe(200)
    await route.abort('connectionreset')
    finished()
  }, { times: 1 })
  await page.getByRole('button', { name: 'Finish', exact: true }).click()
  await answered
  await expect(page.getByText('Blawby couldn’t be reached. Check your connection, then try again.', { exact: true })).toBeVisible()
  await capture('unreachable')
  await page.getByRole('button', { name: 'Finish', exact: true }).click()
  await expect(page).not.toHaveURL(/\/dashboard\/onboarding/)
  const opened = page.url()
  await page.goto(setup)
  await expect(page).toHaveURL(opened)

  const session = await (await page.request.get('/api/auth/get-session')).json() as { session: { activeOrganizationId: string | null } }
  const organizationId = session.session.activeOrganizationId
  expect(organizationId).toBe(initialDraft.organization_id)
  const organizations = await (await page.request.get('/api/auth/organization/list')).json() as Array<{ id: string; name: string; slug: string; metadata: unknown }>
  const created = organizations.find(organization => organization.id === organizationId)
  expect(created?.name).toBe(name)
  const metadata = typeof created?.metadata === 'string' ? JSON.parse(created.metadata) : created?.metadata
  expect(metadata).toMatchObject({ __blawby_organization_creation_marker: initialDraft.draft_id })
  const activatedWorkspaces = await page.request.get('/api/account/organizations?onboarding_status=active')
  expect(activatedWorkspaces.status()).toBe(200)
  expect((await activatedWorkspaces.json()).organizations).toContainEqual(expect.objectContaining({ id: organizationId, name }))

  await expect(page).toHaveURL(new RegExp(`/dashboard/${created!.slug}$`))
  const postLogin = await page.request.get('/api/post-login', { maxRedirects: 0 })
  expect(postLogin.status()).toBe(302)
  expect(postLogin.headers().location).toBe(`/dashboard/${created!.slug}`)

  const context = await (await page.request.get('/api/dashboard/context', { params: { org: created!.slug } })).json() as { organization: { subdomain: string | null } }
  expect(context.organization.subdomain).toBe(subdomain)

  // A private site leads its owner's empty Today. Publishing is an explicit action.
  const website = page.getByTestId('today-website')
  await expect(website).toBeVisible()
  await expect(website.getByRole('link', { name: 'Website preview', exact: true })).toBeVisible()
  await expect(website.getByTestId('site-action')).toHaveText('Publish website')
  await expect(page.getByTestId('today-schedule')).toHaveCount(0)
  const stillPrivate = await readLocalTenant(request, subdomain, '/')
  expect(stillPrivate.status()).toBe(404)
  expect(await stillPrivate.text()).not.toContain(name)
  const reviewer = await browser.newPage()
  try {
    const address = await website.locator('iframe[title="Website preview"]').getAttribute('src')
    expect((await reviewer.goto(address!))?.status()).toBe(200)
    await expect(reviewer.getByRole('heading', { name: 'Fresh from the Andaman, every morning' })).toBeVisible()
  } finally {
    await reviewer.close()
  }
  // The domain page offers the plan that includes a custom domain.
  await page.goto(`/dashboard/${created!.slug}/website/preferences/domains`)
  await expect(page.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', /\/billing\/upgrade\?plan=growth$/)
  await expect(page.getByRole('button', { name: 'Connect domain' })).toHaveCount(0)
  // The included address is private until the site is published; the website's own status beside it says so too.
  await expect(page.getByTestId('catalog-included-address').getByText('Private', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'View plans' }).click()
  await expect(page.getByRole('radio', { name: /^Growth/ })).toBeChecked()
  const websitePath = `/dashboard/${created!.slug}/website`
  const todayPath = `/dashboard/${created!.slug}`
  const confirmation = page.getByRole('dialog', { name: 'Ready to publish your website?', exact: true })
  const makePublic = confirmation.getByRole('button', { name: 'Make public', exact: true })
  const cancel = confirmation.getByRole('button', { name: 'Cancel', exact: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(todayPath)
  await website.getByTestId('site-action').click()
  await expect(confirmation.getByText('Anyone can visit your website once it’s public.', { exact: true })).toBeVisible()
  await expect(makePublic).toBeEnabled()
  await page.screenshot({ path: info.outputPath('today-publish-website-375.png'), animations: 'disabled' })
  await cancel.click()
  await expect(page).toHaveURL(todayPath)
  const cancelled = await readLocalTenant(request, subdomain, '/')
  expect(cancelled.status()).toBe(404)
  const draftSettings = await page.request.get('/api/dashboard/settings', { params: { org: created!.slug } })
  expect(draftSettings.status(), await draftSettings.text()).toBe(200)
  expect(await draftSettings.json()).toMatchObject({ settings: { status: 'inactive' } })
  await page.goto(websitePath)
  await page.getByTestId('catalog-website-status-banner').click()
  await expect(confirmation.getByText('Anyone can visit your website once it’s public.', { exact: true })).toBeVisible()
  await cancel.click()
  await expect(page).toHaveURL(websitePath)
  // Publishing from Today returns to a Today that no longer offers it.
  await page.goto(todayPath)
  await website.getByTestId('site-action').click()
  await makePublic.click()
  await expect(page).toHaveURL(todayPath)
  await expect(website.getByTestId('site-action')).toHaveText('View website')
  await expect(website.getByText('Private', { exact: true })).toHaveCount(0)
  await expect(website.getByText('Live', { exact: true })).toBeVisible()
  const published = await readLocalTenant(request, subdomain, '/')
  expect(published.status()).toBe(200)
  expect(await published.text()).toContain(name)
  // A Publish website tap from a Today drawn before publication returns to Today rather than offering to take the site offline.
  await page.goto(`${websitePath}/preferences/status?from=today`)
  await expect(page).toHaveURL(todayPath)
  await expect(website.getByTestId('site-action')).toHaveText('View website')
  await page.goto(websitePath)
  await expect(page.getByTestId('catalog-website-status-banner').getByText('Published', { exact: true })).toBeVisible()
  const publicAddress = new URL(baseURL!)
  publicAddress.hostname = subdomain + '.' + publicAddress.hostname
  const draftDishName = 'Preview-only tamarind prawns'
  const catalogUrl = `/api/editor/organizations/${organizationId}`
  const locations = await page.request.get(`/api/dashboard/locations?org=${created!.slug}`)
  expect(locations.status(), await locations.text()).toBe(200)
  const { locations: [{ id: locationId }] } = await locations.json() as { locations: [{ id: string }] }
  const draftDish = await page.request.post(`${catalogUrl}/products`, { data: {
    kind: 'dish', name: draftDishName, variants: [{ name: 'Standard', prices: [{ unit_amount: 20000, currency: 'THB' }] }],
  } })
  expect(draftDish.status(), await draftDish.text()).toBe(201)
  const { product: { id: dishId } } = await draftDish.json() as { product: Product }
  const placement = await page.request.put(`${catalogUrl}/products/${dishId}/locations/${locationId}`, { data: { active: true, published: false } })
  expect(placement.status(), await placement.text()).toBe(200)
  // The public menu shows what is published and not the unpublished dish.
  const publicPage = await browser.newPage({ colorScheme: 'light' })
  await publicPage.addInitScript(key => localStorage.setItem(key, 'dark'), PLATFORM_THEME_STORAGE_KEY)
  await publicPage.goto(new URL('/menu', publicAddress).href)
  await expect(publicPage.locator('html')).toHaveClass(/(?:^|\s)dark(?:\s|$)/u)
  await expect.poll(() => publicPage.evaluate(key => localStorage.getItem(key), PLATFORM_THEME_STORAGE_KEY)).toBe('dark')
  await expect(publicPage.getByText('Grilled squid', { exact: true })).toBeVisible()
  await expect(publicPage.getByText(draftDishName, { exact: true })).toHaveCount(0)
  await publicPage.close()
  // Publishing makes the same site public, without a preview token.
  const live = await readLocalTenant(request, subdomain, '/')
  expect(live.status()).toBe(200)
  const liveHtml = await live.text()
  expect(liveHtml).toContain(name)
  // The look the owner chose is the site's: the Forest palette and Lora.
  const settings = await (await page.request.get('/api/dashboard/settings', { params: { org: created!.slug } })).json() as { settings: { palette: { light: { action: string } }; palette_source: string; font_preset: string } }
  expect(settings.settings.palette_source).toBe('custom')
  expect(settings.settings.palette.light.action).toBe(starterPalette('forest').light.action)
  expect(settings.settings.font_preset).toBe('lora')
  expect(liveHtml).toContain('data-font-preset="lora"')
  expect(liveHtml).toContain(`--site-action-light:${starterPalette('forest').light.action}`)

  // The new site's section holds the slug the other tenant's collection holds.
  const own = await page.request.get(`${catalogUrl}/products`, { params: { include: 'collections' } })
  expect(own.status(), await own.text()).toBe(200)
  const ownCollections = (await own.json() as { collections: Array<{ name: string; slug: string; location_id: string | null }> }).collections
  expect(ownCollections).toEqual([expect.objectContaining({ name: 'Small plates', slug: heldCollection.slug, location_id: null })])

  // An anonymous visitor's menu shows the dish, priced, under that section.
  const visitor = await browser.newContext()
  const menu = await visitor.newPage()
  const menuResponse = await menu.goto(new URL('/menu', baseURL!.replace('localhost', `${subdomain}.localhost`)).href)
  expect(menuResponse?.status()).toBe(200)
  const section = menu.locator('section').filter({ has: menu.getByRole('heading', { level: 2, name: 'Small plates', exact: true }) })
  await expect(section).toHaveCount(1)
  await expect(section).toContainText('Grilled squid')
  await expect(section).toContainText(formatMinorAmount(18000, 'THB'))
  await visitor.close()

  const recipePage = await browser.newPage({ colorScheme: 'light' })
  try {
    const current = await (await page.request.get('/api/dashboard/settings', { params: { org: created!.slug } })).json()
    for (const button_color of ['action', 'accent'] as const) {
      const update = await page.request.patch(`/api/dashboard/settings?org=${created!.slug}`, { data: {
        chrome_tone: 'dark', heading_weight: 'bold', heading_color: 'text', button_color,
        ...(button_color === 'action' ? {
          navigation: { header_action: { label: 'Open menu', target: { path: '/menu' } } },
          expected_navigation_revision: current.settings.navigation_revision,
        } : {}),
      } })
      expect(update.status(), await update.text()).toBe(200)
      await recipePage.goto(new URL('/', publicAddress).href)
      await expect(recipePage.locator('header')).toHaveClass(/tenant-band-dark/)
      await expect(recipePage.locator('footer')).toHaveClass(/tenant-band-dark/)
      await expect(recipePage.locator('main h1').first()).toHaveCSS('font-weight', '700')
      const button = recipePage.locator('header [data-public-nav-action]')
      const color = starterPalette('forest').dark[button_color]
      const fill = hexToRgb(color)!
      const text = hexToRgb(getOptimalForeground(color))!
      const background = `rgb(${fill.r}, ${fill.g}, ${fill.b})`
      const foreground = `rgb(${text.r}, ${text.g}, ${text.b})`
      await expect(button).toHaveCSS('background-color', background)
      await expect(button).toHaveCSS('color', foreground)
      await button.hover()
      await expect(button).not.toHaveCSS('background-color', background)
      await expect(button).toHaveCSS('color', foreground)
      await expect(button).toHaveCSS('opacity', '0.9')
      await recipePage.mouse.move(0, 0)
      await button.focus()
      await button.press('Tab')
      await recipePage.keyboard.press('Shift+Tab')
      await expect(button).toBeFocused()
      await expect(button).toHaveCSS('background-color', background)
      await expect.poll(() => button.evaluate(element => getComputedStyle(element).boxShadow)).toContain(background)
    }
  } finally { await recipePage.close() }
  await page.getByRole('link', { name: 'Website preferences', exact: true }).click()
  await page.getByTestId('catalog-status').click()
  await page.getByRole('dialog', { name: 'Take your website offline?', exact: true })
    .getByRole('button', { name: 'Switch to draft', exact: true }).click()
  await expect(page).toHaveURL(`${websitePath}/preferences`)
  await expect(page.getByTestId('catalog-status').getByText('Draft', { exact: true })).toBeVisible()
  const offline = await readLocalTenant(request, subdomain, '/')
  expect(offline.status()).toBe(404)
  expect(await offline.text()).not.toContain(name)
  // Only the import searched Google Maps: typing the business name does not.
  expect(placesRequests.map(url => new URL(url).pathname)).toEqual(['/api/dashboard/google-places/autocomplete', '/api/dashboard/google-places/details'])
})

test('Today resumes the activated restaurant menu without borrowing another business location', async ({ request, playwright, page, baseURL }, testInfo) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Onboarding writes require local disposable data.')
  await startWebsiteSetup(request, baseURL!)
  const name = `E2E Menu Resume ${Date.now().toString(36)}`
  const saved = await request.post('/api/dashboard/onboarding/drafts/active', { data: {
    name, vertical: 'restaurant', source_type: 'manual',
    details: { name, country: 'TH', timezone: 'Asia/Bangkok', source_locale: 'en', currency: 'THB' },
  } })
  expect(saved.status(), await saved.text()).toBe(200)
  const draft = await saved.json() as { draft_id: string; updated_at: string; preview_token: string; subdomain_candidate: string }
  expect(/^[\w-]{43}$/.test(draft.preview_token)).toBe(true)
  const activeDraft = await request.get('/api/dashboard/onboarding/drafts/active')
  expect(activeDraft.status()).toBe(200)
  expect((await activeDraft.json()).draft.preview_token === draft.preview_token).toBe(true)
  const reviewer = await playwright.request.newContext()
  try {
    expect((await readLocalTenant(reviewer, draft.subdomain_candidate, '/')).status()).toBe(404)
    const website = await readLocalTenant(reviewer, draft.subdomain_candidate, '/', { preview_token: draft.preview_token })
    expect(website.status()).toBe(200)
    expect(await website.text()).toContain(name)
  } finally {
    await reviewer.dispose()
  }
  const activation = await request.post(`/api/dashboard/onboarding/drafts/${draft.draft_id}/activate`, { data: { updated_at: draft.updated_at } })
  expect(activation.status(), await activation.text()).toBe(200)
  const created = await activation.json() as { organization_id: string; organization_slug: string; location_id: string; next_url: string }
  const locations = await request.get('/api/dashboard/locations', { params: { org: created.organization_slug, organization: 'true', status: 'all' } })
  expect(locations.status(), await locations.text()).toBe(200)
  expect((await locations.json()).locations).toContainEqual(expect.objectContaining({ id: created.location_id, slug: 'main', status: 'active' }))
  const expectedPath = `/dashboard/${created.organization_slug}/products/first-menu?location_id=${created.location_id}`
  expect(created.next_url).toBe(expectedPath)
  const today = await request.get('/api/dashboard/today', { params: { org: created.organization_slug } })
  expect(today.status(), await today.text()).toBe(200)
  expect((await today.json()).cards).toContainEqual(expect.objectContaining({
    id: `product.create:${created.organization_id}`, to: expectedPath,
    destination: expect.objectContaining({ native: 'guided-offering', query: { kind: 'dish', location_id: created.location_id } }),
  }))
  await loginAs(page.request, baseURL!, 'user-e2e-onboarding-wizard')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`/dashboard/${created.organization_slug}/products/first-menu`)
  await expect(page.getByRole('heading', { name: 'Choose a location for the menu', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('account-setup-empty-menu-375.png') })
  // Its empty Catalog leads to that first menu, and so does Food or drink: a dish is saved into a menu, so nobody reaches a dish form first.
  const firstMenu = new RegExp(`/dashboard/${created.organization_slug}/products/first-menu(\\?|$)`)
  await page.goto(`/dashboard/${created.organization_slug}/products`)
  await expect(page.getByRole('heading', { name: 'No menu yet', exact: true })).toBeVisible()
  await expect(page.getByText('Add your menu to start taking orders.', { exact: true })).toBeVisible()
  await expect(page.getByTestId('empty-action')).toHaveText('Create menu')
  await captureWholePage(page, testInfo.outputPath('account-setup-empty-restaurant-catalog-375.png'))
  await page.getByTestId('empty-action').click()
  await expect(page).toHaveURL(firstMenu)
  await page.goto(`/dashboard/${created.organization_slug}/products/new`)
  await page.getByTestId('catalog-dish').click()
  await expect(page).toHaveURL(firstMenu)
  await expect(page.getByRole('heading', { name: 'Choose a location for the menu', exact: true })).toBeVisible()
  const unscoped = await request.get('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug } })
  expect(unscoped.status()).toBe(200)
  expect((await unscoped.json()).step.id).toBe('location')
  const guide = await request.get('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug, location_id: created.location_id } })
  expect(guide.status(), await guide.text()).toBe(200)
  expect((await guide.json()).step).toMatchObject({ id: 'section', title: 'What should your first menu section be called?' })
  const screen = await request.get('/api/dashboard/catalog', { params: { org: created.organization_slug, document: 'true', view: 'offering_setup', location_id: created.location_id } })
  expect(screen.status(), await screen.text()).toBe(200)
  expect(await screen.json()).toMatchObject({ title: 'What should your first menu section be called?', fields: [expect.objectContaining({ key: 'values.section' })],
    commit: { kind: 'submit_request', method: 'POST', return_key: 'to', base: { action: 'next', step: 'section' } } })

  let currentGuide = await (await request.get('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug, location_id: created.location_id } })).json()
  for (const [step, value] of [['section', 'Lunch'], ['dish', 'Seasonal soup']]) {
    const next = await request.post('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug, location_id: created.location_id },
      data: { action: 'next', step, revision: currentGuide.revision, values: { [step!]: value } } })
    expect(next.status(), await next.text()).toBe(200)
    const read = await request.get('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug, location_id: created.location_id } })
    expect(read.status()).toBe(200)
    currentGuide = await read.json()
  }
  const resumed = await request.get('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug } })
  expect(resumed.status()).toBe(200)
  expect((await resumed.json()).to).toBe(`/dashboard/${created.organization_slug}/products/first-menu?location_id=${created.location_id}&step=photo`)
  await page.goto(`/dashboard/${created.organization_slug}/products/first-menu`)
  await expect(page).toHaveURL(`/dashboard/${created.organization_slug}/products/first-menu?location_id=${created.location_id}&step=photo`)
  await expect(page.getByRole('heading', { name: currentGuide.step.title, exact: true })).toBeVisible()
  const inactive = await request.patch(`/api/dashboard/locations/${created.location_id}`, { params: { org: created.organization_slug }, data: { status: 'inactive' } })
  expect(inactive.status(), await inactive.text()).toBe(200)
  const noLocation = await request.get('/api/dashboard/onboarding/offering', { params: { org: created.organization_slug } })
  expect(noLocation.status()).toBe(200)
  expect((await noLocation.json()).to).toBe(`/dashboard/${created.organization_slug}/locations/new`)
  await page.goto(`/dashboard/${created.organization_slug}/locations/new`)
  await expect(page.getByText('A menu needs a location first.', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('account-setup-menu-needs-location-375.png') })

  const established = seededTenant('restaurant')
  const owner = await playwright.request.newContext({ baseURL })
  try {
    await loginAs(owner, baseURL!, 'user-e2e-kikuzuki-owner')
    const activeDestination = await owner.get('/api/post-login?format=json', { maxRedirects: 0 })
    expect(activeDestination.status()).toBe(200)
    expect(await activeDestination.json()).toEqual({ destination: `/dashboard/${established.slug}` })
    expect(activeDestination.headers()).toMatchObject({
      'x-d1-round-trip-count': '1',
      'x-d1-batch-count': '1',
      'x-d1-single-count': '0',
    })
    const firstMenu = await owner.get('/api/dashboard/catalog', { params: { org: established.slug, view: 'offering_setup', document: 'true' } })
    expect(firstMenu.status()).toBe(200)
    expect((await firstMenu.json()).redirect_to).toBe(`/dashboard/${established.slug}/products?kind=menu`)
    const establishedToday = await owner.get('/api/dashboard/today', { params: { org: established.slug } })
    expect(establishedToday.status(), await establishedToday.text()).toBe(200)
    const body = await establishedToday.json() as { cards: Array<{ to: string | null }> }
    expect(body.cards.every(card => card.to === null || card.to.startsWith(`/dashboard/${established.slug}/`))).toBe(true)
    expect(JSON.stringify(body)).not.toContain(created.location_id)
    expect(JSON.stringify(body)).not.toContain(created.organization_id)
    const catalog = await owner.get('/api/dashboard/catalog', { params: { org: established.slug, native: '1', kind: 'menu' } })
    expect(catalog.status(), await catalog.text()).toBe(200)
    expect((await catalog.json()).screen.rows).toContainEqual(expect.objectContaining({ id: 'create-offering', native: 'create-offering', label: 'Add offering' }))
  } finally {
    await owner.dispose()
  }
})

test('lodging setup starts on Instant Book and Finish opens the first home', async ({ page, baseURL }, info) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Requires isolated CI data')
  await startWebsiteSetup(page.request, baseURL!)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/dashboard/onboarding')
  const next = page.getByRole('button', { name: 'Next', exact: true })
  const capture = (name: string) => captureStep(page, info.outputPath(`account-setup-website-${name}-375.png`))
  const title = (name: string) => page.getByRole('heading', { name, exact: true })
  await page.getByRole('radio', { name: 'Lodging or vacation rentals' }).click()
  await capture('type-chosen')
  await next.click()
  await expect(title('What’s your business called?')).toBeVisible()
  await page.getByRole('textbox', { name: 'Business name' }).fill('Lodging setup')
  await expect(page.getByTestId('website-address')).toContainText('lodging-setup')
  await capture('business')
  await next.click()
  await expect(title('Where is your business based?')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Enter your address', exact: true }).fill('Ao')
  await page.getByRole('button', { name: 'Enter address manually', exact: true }).click()
  await page.getByRole('combobox', { name: 'Country / region', exact: true }).click()
  await page.getByRole('option', { name: 'Thailand', exact: true }).click()
  await next.click()
  await page.getByRole('radio', { name: 'English', exact: true }).click()
  await capture('language')
  await next.click()
  await expect(page.getByRole('combobox', { name: 'Pricing currency', exact: true })).toHaveText('Thai Baht (THB)')
  await capture('currency')
  await next.click()
  const options = page.getByRole('radio')
  await expect(options).toHaveCount(2)
  await expect(options.nth(0)).toHaveAccessibleName(/^Instant Book/)
  await expect(options.nth(0)).toHaveAttribute('aria-checked', 'true')
  await expect(options.nth(1)).toHaveAccessibleName(/^Approve all reservations/)
  await expect(options.nth(1)).toHaveAttribute('aria-checked', 'false')
  await expect(options.nth(1).locator('svg, img')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Finish', exact: true })).toBeEnabled()
  await capture('booking')

  // Another window saves the draft first: Finish says so in the owner's words, keeps the answers, and the next Finish creates the business.
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  await expect(page).toHaveURL(`${baseURL}${WEBSITE_ONBOARDING_EXIT_PATH}`)
  await page.goto('/dashboard/onboarding')
  const finish = page.getByRole('button', { name: 'Finish', exact: true })
  await options.nth(1).click()
  const { draft } = await (await page.request.get('/api/dashboard/onboarding/drafts/active')).json() as { draft: { draft_id: string; updated_at: string } }
  const competing = await page.request.post('/api/dashboard/onboarding/drafts/active', { data: { draft_id: draft.draft_id, updated_at: draft.updated_at, details: { phone: '+66821234567' } } })
  expect(competing.status(), await competing.text()).toBe(200)
  await finish.click()
  await expect(page.getByText(DRAFT_CHANGED, { exact: true })).toBeVisible()
  await expect(options.nth(1)).toHaveAttribute('aria-checked', 'true')
  await capture('changed')
  await finish.click()
  // A lodging business with no homes opens on its first one, not on Today.
  await expect(page).toHaveURL(url => /^\/dashboard\/[^/]+\/products$/.test(url.pathname) && url.searchParams.get('kind') === 'stay')
  const slug = new URL(page.url()).pathname.split('/')[2]!
  await expect(page.getByText('How would you like to add a home?', { exact: true })).toBeVisible()
  await captureWholePage(page, info.outputPath('account-setup-website-finished-lodging-375.png'))
  const settings = async () => (await (await page.request.get('/api/dashboard/settings', { params: { org: slug } })).json() as { settings: { id: string; name: string; confirmation_mode?: string; social_card_refresh: { status: string } } }).settings
  expect((await settings()).name).toBe('Lodging setup')

  // A social card that could not be drawn after a rename keeps its retry in view; the name is saved either way.
  const outcomes = ['failed', 'complete']
  await page.route('**/social-cards/regenerate', route => route.fulfill({ json: { refresh: { status: outcomes.shift() }, results: [], next_cursor: null } }), { times: 2 })
  await page.goto(`/dashboard/${slug}/website/brand/name`)
  await page.getByRole('textbox', { name: 'Brand name' }).fill('Lodging by the sea')
  await page.getByTestId('catalog-save').click()
  const unfinished = page.getByText('The name was saved. Social cards still need updating.', { exact: true })
  await expect(unfinished).toBeVisible()
  await captureWholePage(page, info.outputPath('website-social-cards-after-rename-375.png'))
  expect((await settings()).name).toBe('Lodging by the sea')
  await page.getByRole('button', { name: 'Retry social cards', exact: true }).click()
  await expect(unfinished).toHaveCount(0)

  // A card that failed in the background, as a new business's first one can, is said where its image is set, with the same retry.
  const { id } = await settings()
  await localSql(baseURL!, `UPDATE public_resource_cache_invalidations SET status = 'failed', last_error = 'organization/${id}: Images refused the card' WHERE organization_id = '${id}' AND reason LIKE 'social-card-refresh:%'`)
  await page.goto(`/dashboard/${slug}/website/brand`)
  await expect(page.getByTestId('catalog-sharing-image')).toContainText('Social cards still need updating.')
  await page.getByTestId('catalog-sharing-image').click()
  const failed = page.getByTestId('catalog-social-cards')
  await expect(failed).toContainText('Social cards still need updating.')
  await expect(page.getByText('Images refused the card')).toHaveCount(0)
  await captureWholePage(page, info.outputPath('website-social-cards-failed-375.png'))
  await failed.click()
  await expect(failed).toHaveCount(0)
  await expect.poll(async () => (await settings()).social_card_refresh.status).toBe('complete')
})

test('a guided consultation duration stays visible when empty and filled at 375 px', async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Requires isolated CI data')
  await startWebsiteSetup(page.request, baseURL!)
  const saved = await page.request.post('/api/dashboard/onboarding/drafts/active', { data: {
    name: 'Consultation setup', vertical: 'service', source_type: 'manual',
    details: { name: 'Consultation setup', country: 'TH', timezone: 'Asia/Bangkok', source_locale: 'en', currency: 'THB' },
  } })
  expect(saved.status(), await saved.text()).toBe(200)
  const draft = await saved.json()
  const activated = await page.request.post(`/api/dashboard/onboarding/drafts/${draft.draft_id}/activate`, { data: { updated_at: draft.updated_at } })
  expect(activated.status(), await activated.text()).toBe(200)
  const created = await activated.json()
  const org = created.organization_slug
  let path = `/dashboard/${org}/first-practice-area`
  let product_id: string | undefined
  for (let index = 0; index < 15; index++) {
    const params = { org, ...(product_id ? { product_id } : {}) }
    const read = await page.request.get('/api/dashboard/onboarding/offering', { params })
    expect(read.status(), await read.text()).toBe(200)
    const guide = await read.json()
    expect(guide.step).toBeDefined()
    if (guide.step.id === 'duration') {
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto(path)
      const field = page.getByRole('textbox', { name: guide.step.fields[0].label, exact: true })
      await expect(field).toHaveValue('')
      await expect(field).toHaveAttribute('placeholder', '0')
      await expect(field).toBeVisible()
      await page.screenshot({ path: info.outputPath('account-setup-duration-empty-375.png') })
      await field.fill('30')
      await expect(field).toHaveValue('30')
      await page.screenshot({ path: info.outputPath('account-setup-duration-filled-375.png') })
      return
    }
    const values = Object.fromEntries(guide.step.fields.map((field: { key: string; value: string; choices?: Array<{ value: string }> }) => [field.key, field.value || field.choices?.[0]?.value || '']))
    Object.assign(values, { name: 'Legal consultation', description: 'Discuss your legal questions with an attorney.', meeting: 'online', profile: 'Review attorney', start: '09:00', end: '17:00', timezone: 'Asia/Bangkok' })
    const next = await page.request.post('/api/dashboard/onboarding/offering', { params, data: { action: 'next', step: guide.step.id, revision: guide.revision, values } })
    expect(next.status(), await next.text()).toBe(200)
    path = (await next.json()).to
    product_id = /\/first-practice-area\/([^/?]+)/.exec(path)?.[1]
  }
  throw new Error('The practice-area guide did not reach duration')
})
