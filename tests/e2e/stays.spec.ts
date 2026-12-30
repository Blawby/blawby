import { seededTenant } from './seed/manifest'
import { SeedClient } from './seed/client'
import { subscribe } from './seed/seed'
import { E2E_ADMIN_ID, E2E_PASSWORD, findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { mkdir, readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test'
import { captureWholePage } from './helpers'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs } from './helpers/auth'
import { mcpRequest, publishOwnHostProfile } from './helpers/mcp'
import { localSql, readLocalTenant } from './test-env'
import type { Product } from '../../server/types/products'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../shared/catalog-screen'
import { listingScreenEndpoint } from '../../shared/catalog-routes'
import { ALL_HOMES_VISIBLE_DESKTOP_DAYS } from '../../shared/business-calendar'
import { platformText } from '../../shared/platform-locales'
import { publicArea } from '../../shared/public-area'
import type { PublicStayCalendar, StayQuote } from '../../server/domain/stays'

// A host's place to stay, end to end through the surfaces that own it: the
// one Product editor creates the home, Today adds a stay, and the stay's
// own screen show it and record a payment and a cancellation. Every write is
// read back through a different path than the one that made it.

const TIME_ZONE = 'Asia/Bangkok'

function localDay(offset: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  return new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
}

async function tool<T>(request: APIRequestContext, baseURL: string, organizationId: string, name: string, args: Record<string, unknown>): Promise<{ data: T | null; error: string | null }> {
  const response = await mcpRequest(request, baseURL, { method: 'tools/call', toolName: name, args: { organization_id: organizationId, ...args } })
  expect(response.status()).toBe(200)
  const body = await response.json() as { result?: { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: T } }
  if (body.result?.isError) return { data: null, error: body.result.content?.map(item => item.text).join('\n') ?? 'unknown error' }
  return { data: body.result!.structuredContent!, error: null }
}

// A wrong status explains itself with its body. Reading the body only then
// keeps a request torn down by a timeout from replacing the step that ran out
// of time with "Response has been disposed".
async function expectStatus(response: Pick<APIResponse, 'status' | 'text'>, status: number) {
  expect(response.status(), response.status() === status ? undefined : await response.text()).toBe(status)
}

async function commitListingLeaf(page: Page, status = 200) {
  const written = page.waitForResponse(response => ['POST', 'PUT', 'PATCH'].includes(response.request().method()) && /^\/api\/(editor|dashboard)\//.test(new URL(response.url()).pathname))
  const dialogs = page.getByRole('dialog')
  const save = (await dialogs.count() ? dialogs.last() : page).getByRole('button', { name: 'Save', exact: true, disabled: false })
  await save.click()
  await expectStatus(await written, status)
  await expect(save).toHaveCount(0)
}

/** The photos a home needs before it is listed. */
async function addFivePhotos(request: APIRequestContext, baseURL: string, organizationId: string, productId: string) {
  const assetIds: string[] = []
  for (const name of ['room', 'venue', 'class', 'office', 'dish']) {
    const uploaded = await request.post(`/api/editor/organizations/${organizationId}/media/upload`, { headers: authRequestHeaders(baseURL),
      multipart: { image: { name: `${name}.avif`, mimeType: 'image/avif', buffer: await readFile(`tests/e2e/seed/media/${name}.avif`) } } })
    await expectStatus(uploaded, 200)
    assetIds.push((await uploaded.json() as { asset_id: string }).asset_id)
  }
  const placed = await tool(request, baseURL, organizationId, 'set_media', { placement: { owner_type: 'product', owner_id: productId, slot: 'gallery' }, asset_ids: assetIds })
  expect(placed.error).toBeNull()
}

async function createStayHome(page: Page, baseURL: string, options: { selectDifferentLocation?: boolean; internalName?: string; createInForm?: boolean } = {}) {
  const { selectDifferentLocation = false, internalName = 'Cliff Cabin', createInForm = false } = options
  const request = page.request
  await loginAs(request, baseURL, 'user-e2e-lodging-host')
  const headers = authRequestHeaders(baseURL)
  const slug = `e2e-stays-${crypto.randomUUID().slice(0, 8)}`
  const created = await request.post(`${baseURL}/api/auth/organization/create`, { headers, data: { name: `Stays ${slug}`, slug, default_currency: 'THB', timezone: TIME_ZONE } })
  await expectStatus(created, 200)
  const organizationId = (await created.json() as { id: string }).id
  const provisioned = await request.post(`${baseURL}/api/organizations`, { headers, data: { organization_id: organizationId, name: `Stays ${slug}`, subdomain: slug, vertical: 'lodging', source_locale: 'en' } })
  await expectStatus(provisioned, 200)
  expect((await request.post(`${baseURL}/api/auth/organization/set-active`, { headers, data: { organizationId } })).status()).toBe(200)
  const call = <T>(name: string, args: Record<string, unknown>) => tool<T>(request, baseURL, organizationId, name, args)
  // The host who creates the home looks after it until they give it to someone else.
  const listedMembers = await request.get(`${baseURL}/api/auth/organization/list-members`, { params: { organizationId } })
  await expectStatus(listedMembers, 200)
  const owner = (await listedMembers.json() as { members: Array<{ id: string; role: string; user: { name: string } }> }).members.find(member => member.role === 'owner')!
  const ownerMemberId = owner.id
  const ownerName = owner.user.name
  const locations = await call<{ locations: Array<{ id: string; title: string }> }>('list_locations', {})
  const entryLocation = locations.data!.locations[0]!
  expect(entryLocation).toBeTruthy()
  let location = entryLocation
  if (selectDifferentLocation) {
    const createdLocation = await call<{ location: { id: string; title: string } }>('create_location', { title: 'Cliff Cabin location', timezone: TIME_ZONE, idempotency_key: `${slug}-home-location` })
    expect(createdLocation.error).toBeNull()
    location = createdLocation.data!.location
    expect(location.id).not.toBe(entryLocation.id)
  }
  const placed = await call<{ location: { address: { regionCode: string; addressLines: string[]; locality?: string; administrativeArea?: string; postalCode?: string } | null } }>('get_location', { location_id: location.id })
  expect(placed.error).toBeNull()
  // The home reads its location's address in the shape a home is added with.
  const postal = placed.data!.location.address
  const homeAddress = postal && { address: postal.addressLines.join(', '), city: postal.locality ?? null, state: postal.administrativeArea ?? null, country: postal.regionCode, zip_code: postal.postalCode ?? null }

  const productEndpoint = `/api/editor/organizations/${organizationId}/products`
  let saved: Pick<APIResponse, 'status' | 'text' | 'json'>
  if (createInForm) {
    // The creation journeys exercise the form that owns the home's title, location and stay facts.
    await page.goto(`/dashboard/${slug}/products/new?kind=stay&location_id=${encodeURIComponent(entryLocation.id)}`)
    await expect(page).toHaveURL(`/dashboard/${slug}/products/new?kind=stay&location_id=${encodeURIComponent(entryLocation.id)}`)
    if (selectDifferentLocation) {
      await page.getByRole('combobox', { name: 'Location*', exact: true }).click()
      await page.getByRole('option', { name: location.title, exact: true }).click()
    }
    await page.getByRole('textbox', { name: 'Internal name', exact: true }).fill(internalName)
    await page.getByRole('textbox', { name: 'Listing title', exact: true }).fill('Cliff Cabin')
    if (selectDifferentLocation) {
      await page.getByRole('link', { name: /^(Add|Edit) address$/ }).click()
      await expect(page.getByRole('heading', { name: 'Address', exact: true })).toBeVisible()
      await page.goBack()
      await expect(page.getByRole('textbox', { name: 'Listing title', exact: true })).toHaveValue('Cliff Cabin')
    }
    await page.getByRole('textbox', { name: 'Sleeps' }).fill('4')
    await page.getByRole('textbox', { name: 'Minimum nights' }).fill('2')
    await page.getByRole('combobox', { name: 'Looked after by*', exact: true }).click()
    await page.getByRole('option', { name: ownerName, exact: true }).click()
    const creation = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === productEndpoint)
    await page.locator('#dashboard-panel-product').getByRole('button', { name: 'Create place to stay', exact: true }).click()
    saved = await creation
  } else {
    // Other journeys start from the same editor write and exercise their own UI boundary.
    saved = await request.post(productEndpoint, { headers, data: {
      kind: 'stay', name: 'Cliff Cabin', active: true, idempotency_key: `${slug}-home`, stay: { internal_name: internalName, location_id: location.id, assigned_member_id: ownerMemberId,
        check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 2 },
    } })
  }
  await expectStatus(saved, 201)
  const productId = (await saved.json() as { product: { id: string } }).product.id
  const productPage = `/dashboard/${slug}/products/${productId}?location_id=${encodeURIComponent(location.id)}`
  if (!createInForm) await page.goto(productPage)
  await expect(page).toHaveURL(url => url.pathname === `/dashboard/${slug}/products/${productId}`
    && url.searchParams.get('location_id') === location.id)
  expect(productId).toMatch(/^[0-9a-f-]{36}$/)
  const unknownPropertyFacts = { listing_type: null, total_floors: null, listing_floor: null, year_built: null, property_size: null, property_size_unit: null }
  const home = await call<{ product: { kind: string; slug: string; unit_label: string; stay: Record<string, unknown> } }>('get_product', { product_id: productId })
  expect((await call<{ products: Product[] }>('get_product', { product_ids: [productId] })).data!.products.map(product => product.id)).toEqual([productId])
  expect(home.error).toBeNull()
  expect(home.data!.product).toMatchObject({ kind: 'stay', unit_label: 'night', stay: { internal_name: internalName, location_id: location.id, check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 2, ...unknownPropertyFacts } })
  const api = (path: string) => `${baseURL}/api/dashboard/${path}${path.includes('?') ? '&' : '?'}org=${encodeURIComponent(slug)}`
  return { request, headers, slug, organizationId, location, homeAddress, call, api, productId, unknownPropertyFacts, home, ownerMemberId, ownerName }
}


test('selected nights show the booking window without turning it into a manual block', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Creates an organization in isolated local D1')
  const { slug, productId } = await createStayHome(page, baseURL!)
  const editor = `/dashboard/${slug}/products/${productId}/availability`
  await page.goto(`${editor}/availability-window`)
  await expect(page.getByRole('radio', { name: 'All future dates', exact: true })).toBeChecked()
  await page.getByRole('radio', { name: 'Dates unavailable by default', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === editor)
  const date = localDay(2)
  const calendarRead = `/api/dashboard/bookings/calendar?org=${slug}&unit=nights&product_id=${productId}&from=${date}&to=${localDay(3)}`
  for (const [version, available] of [['1.9.7 (75)', true], ['1.9.8 (76)', false]] as const) {
    const read = await page.request.get(calendarRead, { headers: { ...authRequestHeaders(baseURL!), 'x-blawby-app-version': version } })
    await expectStatus(read, 200)
    const { homes } = await read.json()
    expect(homes[0].nights).toMatchObject([{ date, available, closed: false, booking_id: null }])
  }
  await page.goto(`/dashboard/${slug}/calendar?view=homes&date=${date}`)
  await page.getByTestId(`night-${productId}-${date}`).click()
  await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
  const availability = page.locator('#dashboard-panel-stay-nights').getByTestId('catalog-availability')
  await expect(availability).toContainText('Unavailable')
  await expect(availability).toContainText('Availability window · Dates unavailable by default')
  // Availability is chosen with radios; closed dates offer neither those nor the switch they replaced.
  await expect(availability.getByRole('radio').or(availability.getByRole('switch'))).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('calendar-unavailable-booking-window.png'), animations: 'disabled' })

  const rollingWindow = page.getByRole('radio', { name: '3 months in advance', exact: true })
  await page.goto(`${editor}/availability-window`)
  await rollingWindow.click()
  await commitListingLeaf(page)
  await expect(page).toHaveURL(url => url.pathname === editor)

  const outside = localDay(92)
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}/calendar?view=homes&date=${outside}`)
  await page.getByTestId(`night-${productId}-${outside}`).click()
  await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
  await expect(availability).toContainText('Unavailable')
  await expect(availability).toContainText('Availability window · 3 months in advance')
  await expect(availability.getByRole('radio').or(availability.getByRole('switch'))).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('calendar-outside-rolling-window.png'), animations: 'disabled' })

  await availability.click()
  await expect(page).toHaveURL(url => url.pathname === `/dashboard/${slug}/calendar/settings/stay/availability-window`
    && url.searchParams.get('product_id') === productId && url.searchParams.get('category') === 'availability'
    && url.searchParams.get('view') === 'homes' && url.searchParams.get('date') === outside)
  await expect(rollingWindow).toBeChecked()
})

test('a home saves its booking method and each request exception at 375 px', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Creates an organization; requires isolated local D1')
  await page.setViewportSize({ width: 375, height: 900 })
  const { slug, productId } = await createStayHome(page, baseURL!)
  const home = `/dashboard/${slug}/products/${productId}`
  const evidence = '.github/pr-evidence/booking-method-and-requests'
  await mkdir(evidence, { recursive: true })
  const availability = `${home}/availability`
  // Requests for longer stays and inside the advance notice are offered on an Instant Book home too, as Airbnb's, and stay on under Approve all reservations.
  const longer = page.getByRole('switch', { name: 'Allow requests for longer stays', exact: true })
  const allowRequests = async (path: string, label: string, choice: string) => {
    await page.goto(`${availability}/${path}`)
    await page.getByRole('radio', { name: choice, exact: true }).click()
    const exception = page.getByRole('switch', { name: label, exact: true })
    await expect(exception).not.toBeChecked()
    await exception.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === availability)
    await page.goto(`${availability}/${path}`)
    await expect(exception).toBeChecked()
    await exception.scrollIntoViewIfNeeded()
    await captureWholePage(page, `${evidence}/${path}-375.png`)
  }
  await page.goto(`${availability}/maximum-nights`)
  await page.getByRole('spinbutton', { name: 'Maximum nights', exact: true }).fill('28')
  await expect(longer).not.toBeChecked()
  await longer.click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === availability)
  await page.goto(`${availability}/maximum-nights`)
  await expect(longer).toBeChecked()
  await longer.scrollIntoViewIfNeeded()
  await captureWholePage(page, `${evidence}/maximum-nights-instant-375.png`)
  await allowRequests('advance-notice', 'Allow requests inside the advance notice period', 'At least 2 days')
  // The same day has the switch only with a cutoff before check-in to be inside.
  const inside = page.getByRole('switch', { name: 'Allow requests inside the advance notice period', exact: true })
  await page.getByRole('radio', { name: 'Same day', exact: true }).click()
  await expect(inside).toHaveCount(0)
  const cutoff = page.getByRole('combobox', { name: 'Same-day advance notice', exact: true })
  await cutoff.click()
  await page.getByRole('option', { name: '3 hours before check-in', exact: true }).click()
  await expect(inside).toBeChecked()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === availability)
  await page.goto(`${availability}/advance-notice`)
  await expect(cutoff).toHaveText('3 hours before check-in')
  await expect(inside).toBeChecked()
  await page.goto(home)
  await page.getByRole('link', { name: /^Booking settings/ }).click()
  const instant = page.getByRole('radio', { name: 'Instant Book', exact: true })
  const review = page.getByRole('radio', { name: 'Approve all reservations', exact: true })
  await expect(instant).toBeChecked()
  await review.click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === home)
  await expect(page.getByRole('link', { name: /^Booking settings.*Approve all reservations/ })).toBeVisible()
  await page.getByRole('link', { name: /^Booking settings/ }).click()
  await expect(review).toBeChecked()
  await captureWholePage(page, `${evidence}/booking-settings-375.png`)

  await page.goto(`${availability}/maximum-nights`)
  await expect(longer).toBeChecked()
  await page.goto(`${availability}/advance-notice`)
  await expect(page.getByRole('switch', { name: 'Allow requests inside the advance notice period', exact: true })).toBeChecked()
  await allowRequests('availability-window', 'Allow requests beyond the availability window', '3 months in advance')
  await page.goto(`${availability}/preparation-time`)
  await captureWholePage(page, `${evidence}/preparation-time-375.png`)
})

// The editor's View mode wraps the real guest page in one iframe.
function previewLocators(page: Page) {
  const previewLink = page.locator('#dashboard-panel-product').getByRole('link', { name: 'View', exact: true })
  const previewModal = page.getByRole('dialog', { name: 'Listing preview', exact: true })
  const previewIframe = previewModal.locator('iframe[title="Listing preview"]')
  return { previewLink, previewModal, previewIframe, preview: previewIframe.contentFrame() }
}

test('a host lists, pauses and unlists a priced place to stay', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Creates an organization; requires isolated local D1')
  const { request, headers, slug, organizationId, location, call, productId, ownerMemberId } = await createStayHome(page, baseURL!)
  const invitePath = `/api/dashboard/members/invitations?org=${encodeURIComponent(slug)}`
  const staffInvite = await request.get(invitePath)
  await expectStatus(staffInvite, 200)
  const { fields } = await staffInvite.json() as { fields: Array<{ key: string; choices?: Array<{ value: string }> }> }
  expect(fields.find(field => field.key === 'role')!.choices!.map(role => role.value).sort()).toEqual(['admin', 'cleaner', 'maintenance', 'member', 'owner', 'property_manager'])
  const outsider = await browser.newContext({ baseURL })
  try {
    await loginAs(outsider.request, baseURL!, 'user-e2e-oauth-private-cimd')
    await expectStatus(await outsider.request.get(invitePath), 404)
  } finally {
    await outsider.close()
  }
  const sitePages = await call<{ built_in_pages: Array<{ path: string }>; pages: Array<{ id: string; path: string }> }>('list_site_pages', {})
  expect(sitePages.error).toBeNull()
  expect(sitePages.data!.built_in_pages.map(item => item.path)).toContain('/stays')
  expect(sitePages.data!.built_in_pages.map(item => item.path)).not.toContain('/locations')
  const homePage = sitePages.data!.pages.find(item => item.path === '/')!
  const { data: homeRead } = await call<{ page: { id: string; updated_at: string; path: string; title: string; page_type: string; recipe: string | null; sort_order: number; blocks: unknown[] } }>('get_site_page', { variant_id: homePage.id })
  const locationGrid = await call('update_site_page', {
    variant_id: homeRead!.page.id, updated_at: homeRead!.page.updated_at, path: homeRead!.page.path, title: homeRead!.page.title, page_type: homeRead!.page.page_type, recipe: homeRead!.page.recipe, sort_order: homeRead!.page.sort_order,
    blocks: [...homeRead!.page.blocks, { type: 'location_grid', data: { location_ids: [location.id] } }],
  })
  expect(JSON.parse(locationGrid.error!)).toMatchObject({ status: 400, message: 'Lodging pages list homes with a product grid; location pages are not available' })
  const { previewLink, previewModal, previewIframe } = previewLocators(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/dashboard/${slug}/products`)
  const card = page.getByTestId(`selector-item-${productId}`)
  await card.click()
  await page.getByRole('link', { name: /^Internal name/ }).click()
  const nameEditor = page.locator('#dashboard-panel-product-internal-name')
  await nameEditor.getByRole('textbox', { name: 'Internal name', exact: true }).fill('North Cliff Cabin')
  const saveName = page.waitForResponse(response => response.request().method() === 'PATCH'
    && new URL(response.url()).pathname.endsWith(`/products/${productId}`))
  await nameEditor.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await saveName).status()).toBe(200)
  await expect(page.getByRole('link', { name: /North Cliff Cabin/ })).toBeVisible()
  const scoped = await request.get(`/api/dashboard/catalog?org=${slug}&kind=stay&location_id=${location.id}`)
  await expectStatus(scoped, 200)
  expect(await scoped.json()).toMatchObject({ screen: { rows: [{ id: productId, label: 'North Cliff Cabin' }] } })
  // This home has no Airbnb listing, so removing it says nothing about Airbnb.
  const listingScreen = await request.get(`/api/dashboard/catalog?${new URLSearchParams({ org: slug, document: 'true', view: 'listing', product_id: productId, screen: 'index' })}`)
  await expectStatus(listingScreen, 200)
  const { rows: listingRows } = await listingScreen.json() as { rows: Array<{ id: string; action?: { confirm?: { title: string; detail: string; confirm_label: string } } }> }
  expect(listingRows.find(row => row.id === 'remove')!.action!.confirm).toEqual({ title: 'Remove North Cliff Cabin',
    detail: 'It leaves your calendar, catalog, website and bill. Past stays and guest conversations stay where you read them. This can’t be undone.',
    confirm_label: 'Remove North Cliff Cabin', cancel_label: 'Cancel' })
  // The guest page is the one the editor previews, without the preview token.
  await page.goto(`/dashboard/${slug}/products/${productId}`)
  await previewLink.click()
  await expect(previewModal).toBeVisible()
  const previewURL = new URL((await previewIframe.getAttribute('src'))!, baseURL!)
  previewURL.searchParams.delete('preview_token')
  await previewModal.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(previewModal).not.toBeVisible()

  // Visibility and accepting bookings are separate writes. A real nightly
  // price makes this home publishable without changing the earlier unpriced proof.
  await page.goto(`/dashboard/${slug}/products/${productId}/price`)
  const priceIndex = page.locator('#dashboard-panel-product-price')
  await priceIndex.getByRole('link', { name: 'Per night Not set', exact: true }).click()
  const nightlyPrice = page.locator('#dashboard-panel-product-price-nightly')
  // The field still announces its currency when a host edits the amount.
  await nightlyPrice.getByRole('textbox', { name: 'Per night (THB)', exact: true }).fill('150')
  const priceSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/dashboard/stay-homes/${productId}`)
  await nightlyPrice.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await priceSaved).status()).toBe(200)
  await expect(page).toHaveURL(url => url.pathname.endsWith(`/products/${productId}/price`))
  await expect(priceIndex.getByRole('link', { name: 'Per night ฿150 per night', exact: true })).toBeVisible()
  const policySaved = await request.patch(`${baseURL}/api/editor/organizations/${organizationId}/products/${productId}`, { data: { stay: { cancellation_policy: 'flexible' } } })
  await expectStatus(policySaved, 200)
  const pricedProduct = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(pricedProduct.error).toBeNull()
  expect(pricedProduct.data!.product.variants[0]!.prices).toContainEqual(expect.objectContaining({ unit_amount: 150_00, currency: 'THB' }))
  expect(pricedProduct.data!.product.active).toBe(true)
  expect(pricedProduct.data!.product.stay!.cancellation_policy).toBe('flexible')
  expect(pricedProduct.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(false)
  // Airbnb's additional policy option: the host lets guests pay 10% less for a non-refundable stay.
  expect(pricedProduct.data!.product.stay!.non_refundable_option).toBe(false)
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}/products/${productId}/cancellation`)
  await page.getByRole('link', { name: /^Additional policy options/ }).click()
  await expect(page.getByRole('radio', { name: /^None/ })).toBeVisible()
  await expect(page.getByText(/Full refund within 24 hours of confirmation/)).toBeVisible()
  const airbnbDisclosure = page.getByText('Turning the non-refundable option on or off also changes it on your connected Airbnb listing.', { exact: true })
  await expect(airbnbDisclosure).toHaveCount(0)
  await page.getByRole('radio', { name: /^Non-refundable/ }).click()
  const optionSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/editor/organizations/${organizationId}/products/${productId}`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expectStatus(await optionSaved, 200)
  // The editor, read again, holds what was saved.
  await page.goto(`/dashboard/${slug}/products/${productId}/cancellation/additional`)
  await expect(page.getByRole('radio', { name: /^Non-refundable/ })).toBeChecked()
  await expect(page.getByRole('radio', { name: /^None/ })).not.toBeChecked()
  expect((await call<{ product: Product }>('get_product', { product_id: productId })).data!.product.stay!.non_refundable_option).toBe(true)
  // Give this disposable home a connected Airbnb listing for the screen read.
  // The connected fixture is removed before any further product writes.
  const product = productId.replaceAll("'", "''")
  const organization = organizationId.replaceAll("'", "''")
  const channel = `non-refundable-${product}`
  try {
    await localSql(baseURL!, `INSERT INTO channex_connections (id, organization_id, status, channel_id, connected_at)
      VALUES ('${channel}', '${organization}', 'connected', '${channel}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES ('${organization}', '${product}', 'channex', '${channel}-property', '${channel}-room', '${channel}-rate', 'complete', 0);
      INSERT INTO product_airbnb_listings (listing_id, organization_id, product_id, channel_id, import_stage, enabled)
      VALUES ('${channel}', '${organization}', '${product}', '${channel}', 'complete', 1);`)
    await page.goto(`/dashboard/${slug}/products/${productId}/cancellation/additional`)
    await expect(airbnbDisclosure).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('listing-editor-non-refundable-375.png'), animations: 'disabled' })
  } finally {
    await localSql(baseURL!, `DELETE FROM product_airbnb_listings WHERE organization_id = '${organization}' AND listing_id = '${channel}';
      DELETE FROM product_channel_mappings WHERE organization_id = '${organization}' AND product_id = '${product}' AND provider = 'channex';
      DELETE FROM channex_connections WHERE organization_id = '${organization}' AND id = '${channel}';`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  const publicationPath = `/dashboard/${slug}/products/${productId}/publication`
  const publicationEndpoint = `/api/editor/organizations/${organizationId}/products/${productId}/publication`
  // Guests see who looks after a home, so it is listed only with a host whose profile is published.
  const hostless = await request.put(`${baseURL}${publicationEndpoint}`, { data: { published: true } })
  await expectStatus(hostless, 409)
  expect((await hostless.json()).data).toEqual({ code: 'HOST_REQUIRED', field: 'host' })
  const unlisted = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(unlisted.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(false)
  // The organization is this test's own, so the host's published profile is left with it.
  const host = await publishOwnHostProfile(request, baseURL!, organizationId, 'Cliff Cabin host')
  const members = await call<{ members: Array<{ id: string; user: { id: string } }> }>('list_organization_members', {})
  expect(members.error).toBeNull()
  const membership = members.data!.members.find(member => member.id === host.memberId)!
  expect(membership.user.id).not.toBe(membership.id)
  const userIdAssignment = await call('update_product', { product_id: productId, stay: { assigned_member_id: membership.user.id } })
  expect(JSON.parse(userIdAssignment.error!)).toMatchObject({ status: 422, code: 'INVALID_RESPONSIBILITY', message: 'The responsible member must belong to this organization' })
  const unchangedAssignment = await request.get(`${baseURL}/api/editor/organizations/${organizationId}/products/${productId}`)
  await expectStatus(unchangedAssignment, 200)
  expect((await unchangedAssignment.json()).product.stay).toMatchObject({ assigned_member_id: ownerMemberId })
  const hosted = await call<{ product: Product }>('update_product', { product_id: productId, stay: { assigned_member_id: host.memberId } })
  expect(hosted.error).toBeNull()
  expect(hosted.data!.product.stay).toMatchObject({ assigned_member_id: host.memberId })
  // A home is listed with the five photos the guided setup asks for: until they are added its steps ask for them and do not offer Publish listing.
  const steps = page.locator('#dashboard-panel-product-publication')
  await page.goto(`${publicationPath}`)
  await expect(steps.getByTestId('catalog-photo')).toContainText('Add 5 photos')
  await expect(steps.getByTestId('catalog-visibility')).toHaveCount(0)
  await addFivePhotos(request, baseURL!, organizationId, productId)
  const productEndpoint = `/api/editor/organizations/${organizationId}/products/${productId}`
  const activationHandoff = { status: 409, code: 'HOME_ACTIVATION_REQUIRES_DASHBOARD', operation_completed: false, action_required: true, dashboard_url: `${baseURL}/dashboard/${slug}/products` }
  const unpublishedNativeRead = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(unpublishedNativeRead, 200)
  const unpublishedNative = (await unpublishedNativeRead.json() as { product: Product }).product
  const refusedPublication = await call('set_product_publication', { product_id: productId, published: true })
  expect(refusedPublication.data).toBeNull()
  expect(JSON.parse(refusedPublication.error!)).toMatchObject(activationHandoff)
  const unchangedPublication = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(unchangedPublication, 200)
  expect((await unchangedPublication.json()).product).toEqual(unpublishedNative)
  const publicationBodies: unknown[] = []
  const availabilityBodies: unknown[] = []
  page.on('request', outgoing => {
    const path = new URL(outgoing.url()).pathname
    if (path === publicationEndpoint && outgoing.method() === 'PUT') publicationBodies.push(outgoing.postDataJSON())
    if (path === productEndpoint && outgoing.method() === 'PATCH') availabilityBodies.push(outgoing.postDataJSON())
  })
  await page.goto(`${publicationPath}/visibility`)
  const publicationOverview = page.locator('#dashboard-panel-product-publication')
  const savedVisibility = publicationOverview.getByTestId('catalog-visibility')
  const visibility = page.locator('#dashboard-panel-product-visibility')
  await expect(savedVisibility).toBeVisible()
  await expect(savedVisibility).toContainText('Publish listing')
  await expect(savedVisibility).toContainText('Show on your website')
  await expect(visibility.getByRole('heading', { name: 'Publish listing', exact: true })).toBeVisible()
  await expect(visibility.getByRole('radio', { name: /^Not published/ })).toBeChecked()
  await expect(visibility.getByRole('link', { name: 'Plan and billing' })).toHaveCount(0)
  await visibility.getByText('Published', { exact: true }).click()
  await expect(visibility.getByRole('radio', { name: /^Published/ })).toBeChecked()
  await expect(visibility.getByText('Published, this home is included in Basic.', { exact: true })).toBeVisible()
  await expect(visibility.getByRole('link', { name: 'Plan and billing' })).toBeVisible()
  await expect(savedVisibility).toContainText('Publish listing')
  const interceptVisibility = (url: URL) => url.pathname === publicationEndpoint
  await page.route(interceptVisibility, async route => route.request().method() === 'PUT' ? await route.abort('failed') : await route.continue())
  const interruptedVisibility = page.waitForEvent('requestfailed', outgoing => outgoing.method() === 'PUT' && new URL(outgoing.url()).pathname === publicationEndpoint)
  await visibility.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await interruptedVisibility).failure()).toEqual({ errorText: 'net::ERR_FAILED' })
  // A save that never reached the server is said in the document's own words, never the browser's.
  await expect(visibility.getByRole('alert')).toHaveText('Blawby couldn’t be reached. Check your connection, then try again.')
  await expect(visibility.getByRole('radio', { name: /^Published/ })).toBeChecked()
  await expect(visibility.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await expect(savedVisibility).toContainText('Publish listing')
  expect(publicationBodies).toEqual([{ published: true }])
  expect(availabilityBodies).toEqual([])
  const failedVisibility = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(failedVisibility.error).toBeNull()
  expect(failedVisibility.data!.product).toMatchObject({ active: true, name: pricedProduct.data!.product.name, details: pricedProduct.data!.product.details })
  expect(failedVisibility.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(false)
  await page.unroute(interceptVisibility)
  const visibilitySaved = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === publicationEndpoint)
  await visibility.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await visibilitySaved).status()).toBe(200)
  await expect(page).toHaveURL(`${baseURL}${publicationPath}`)
  // A published home with no booking channel is Listed: one row for the website, its dot green and named for screen readers.
  const statusCard = publicationOverview.getByTestId('catalog-listing-status')
  await expect(statusCard.getByText('Listed', { exact: true })).toBeVisible()
  await expect(statusCard.getByTestId('catalog-channel-website')).toHaveAccessibleName('Your website, Listed')
  await page.setViewportSize({ width: 375, height: 844 })
  await page.reload()
  await expect(statusCard.getByText('Listed', { exact: true })).toBeVisible()
  await expect(page.getByTestId('catalog-artwork')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-row-07-listing-status-375.png'), animations: 'disabled' })
  // Connected to Airbnb, the home's dot is what Channex last reported, read back on Listing status and in Catalog: accepting bookings, unlisted on Airbnb, still importing.
  const airbnb = `listing-status-${product}`
  const airbnbRows = `organization_id = '${organization}' AND listing_id = '${airbnb}'`
  try {
    await localSql(baseURL!, `INSERT INTO channex_connections (id, organization_id, status, channel_id, connected_at, is_active, token_invalid, rate_plans, checked_at)
      VALUES ('${airbnb}', '${organization}', 'connected', '${airbnb}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1, 0,
        json_array(json_object('rate_plan_id', '${airbnb}-rate', 'listing_id', '${airbnb}')), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled, hosted_channels)
      VALUES ('${organization}', '${product}', 'channex', '${airbnb}-property', '${airbnb}-room', '${airbnb}-rate', 'complete', 1, '[]');
      INSERT INTO product_airbnb_listings (listing_id, organization_id, product_id, channel_id, import_stage, enabled, has_availability, synchronization_category, checked_at)
      VALUES ('${airbnb}', '${organization}', '${product}', '${airbnb}', 'complete', 1, 1, 'sync_all', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`)
    for (const [state, change, title, label, tone] of [
      ['green', '', 'Listed', 'Listed', 'success'],
      ['red', `UPDATE product_airbnb_listings SET has_availability = 0 WHERE ${airbnbRows}`, 'Listing status', 'Unlisted', 'error'],
      ['amber', `UPDATE product_airbnb_listings SET has_availability = 1, import_stage = 'mapping', enabled = 0 WHERE ${airbnbRows};
        INSERT INTO airbnb_sync_jobs (id, organization_id, listing_id, product_id, action, state, created_at, updated_at)
        VALUES ('${airbnb}', '${organization}', '${airbnb}', '${product}', 'sync', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, 'Listing status', 'In progress', 'warning'],
    ] as const) {
      if (change) await localSql(baseURL!, change)
      await page.goto(publicationPath)
      await expect(statusCard.getByText(title, { exact: true })).toBeVisible()
      await expect(statusCard.getByTestId('catalog-channel-website')).toHaveAccessibleName('Your website, Listed')
      await expect(statusCard.getByTestId('catalog-channel-website').getByTestId('status-dot-success')).toBeVisible()
      await expect(statusCard.getByTestId('catalog-channel-airbnb')).toHaveAccessibleName(`Airbnb, ${label}`)
      await expect(statusCard.getByTestId('catalog-channel-airbnb').getByTestId(`status-dot-${tone}`)).toBeVisible()
      await expect(statusCard.getByTestId(`status-dot-${tone}`)).toHaveCount(2)
      await page.screenshot({ path: testInfo.outputPath(`listing-editor-status-airbnb-${state}-375.png`), animations: 'disabled' })
      await page.goto(`/dashboard/${slug}/products`)
      const tile = page.getByTestId(`selector-item-${productId}`).filter({ visible: true })
      await expect(tile.getByTestId(`status-dot-${tone}`)).toBeVisible()
      if (state !== 'green') await expect(tile).toHaveAccessibleName(new RegExp(`Your website, Listed\\. Airbnb, ${label}$`))
      await page.screenshot({ path: testInfo.outputPath(`listing-editor-catalog-airbnb-${state}-375.png`), animations: 'disabled' })
    }
  } finally {
    await localSql(baseURL!, `DELETE FROM airbnb_sync_jobs WHERE ${airbnbRows};
      DELETE FROM product_airbnb_listings WHERE ${airbnbRows};
      DELETE FROM product_channel_mappings WHERE organization_id = '${organization}' AND product_id = '${product}' AND provider = 'channex';
      DELETE FROM channex_connections WHERE organization_id = '${organization}' AND id = '${airbnb}';`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  const listedProduct = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(listedProduct.error).toBeNull()
  expect(listedProduct.data!.product).toMatchObject({ active: true, name: pricedProduct.data!.product.name, details: pricedProduct.data!.product.details })
  expect(listedProduct.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(true)
  expect(publicationBodies).toEqual([{ published: true }, { published: true }])
  expect(availabilityBodies).toEqual([])

  // MCP can edit a home but activation is completed through its own dashboard.
  // The independent editor read proves the refusal leaves the saved home alone.
  const pauseForMcp = await request.patch(`${baseURL}${productEndpoint}`, { headers, data: { active: false } })
  await expectStatus(pauseForMcp, 200)
  const pausedNativeRead = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(pausedNativeRead, 200)
  const pausedNative = (await pausedNativeRead.json() as { product: Product }).product
  expect(pausedNative.active).toBe(false)
  expect(pausedNative.publications.find(item => item.organization_id === organizationId)!.published).toBe(true)
  const refusedActivation = await call('update_product', { product_id: productId, active: true })
  expect(refusedActivation.data).toBeNull()
  expect(JSON.parse(refusedActivation.error!)).toMatchObject(activationHandoff)
  const unchangedHome = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(unchangedHome, 200)
  expect((await unchangedHome.json()).product).toEqual(pausedNative)
  const resumeAfterMcp = await request.patch(`${baseURL}${productEndpoint}`, { headers, data: { active: true } })
  await expectStatus(resumeAfterMcp, 200)
  const resumedNative = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(resumedNative, 200)
  expect((await resumedNative.json()).product).toMatchObject({ id: productId, active: true })
  const locationEndpoint = `${baseURL}/api/dashboard/locations/${location.id}?org=${slug}`
  const pauseLocation = await request.patch(locationEndpoint, { headers, data: { status: 'inactive' } })
  await expectStatus(pauseLocation, 200)
  const inactiveLocationRead = await request.get(locationEndpoint)
  await expectStatus(inactiveLocationRead, 200)
  const inactiveLocation = (await inactiveLocationRead.json()).location
  expect(inactiveLocation.status).toBe('inactive')
  const homeAtInactiveLocationRead = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(homeAtInactiveLocationRead, 200)
  const homeAtInactiveLocation = (await homeAtInactiveLocationRead.json()).product
  const refusedLocation = await call('update_location', { location_id: location.id, status: 'active' })
  expect(refusedLocation.data).toBeNull()
  expect(JSON.parse(refusedLocation.error!)).toMatchObject(activationHandoff)
  const unchangedLocation = await request.get(locationEndpoint)
  await expectStatus(unchangedLocation, 200)
  expect((await unchangedLocation.json()).location).toEqual(inactiveLocation)
  const unchangedHomeAtLocation = await request.get(`${baseURL}${productEndpoint}`)
  await expectStatus(unchangedHomeAtLocation, 200)
  expect((await unchangedHomeAtLocation.json()).product).toEqual(homeAtInactiveLocation)
  const resumeLocation = await request.patch(locationEndpoint, { headers, data: { status: 'active' } })
  await expectStatus(resumeLocation, 200)
  const resumedLocationRead = await request.get(locationEndpoint)
  await expectStatus(resumedLocationRead, 200)
  expect((await resumedLocationRead.json()).location).toMatchObject({ id: location.id, status: 'active' })

  await page.goto(`/dashboard/${slug}/products/${productId}/photo`)
  await expect(page.getByRole('heading', { name: 'Photo tour', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 375, height: 844 })
  await page.screenshot({ path: testInfo.outputPath('listing-editor-photo-tour-146-375.png'), animations: 'disabled' })
  await page.getByTestId('dashboard-action-add').click()
  await expect(page.getByRole('menuitem', { name: 'Add a room or space', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-photo-tour-menu-375.png'), animations: 'disabled' })
  await page.getByTestId('dashboard-action-add').click()
  await page.setViewportSize({ width: 1440, height: 900 })
  const arrivalTab = page.getByRole('tab', { name: 'Arrival guide', exact: true })
  await arrivalTab.click()
  await expect(arrivalTab).toHaveAttribute('aria-selected', 'true')
  await previewLink.click()
  const arrivalPreview = page.getByRole('dialog', { name: 'Arrival guide', exact: true })
  await expect(arrivalPreview).toContainText('Private preview for your team')
  await expect(arrivalPreview.locator('iframe')).toHaveCount(0)
  await arrivalPreview.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(arrivalPreview).toBeHidden()
  await expect(page).toHaveURL(url => url.searchParams.get('guide') === 'arrival' && !url.searchParams.has('editMode'))

  const anonymousListing = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  try {
    const guest = await anonymousListing.newPage()
    const guestResponse = await guest.goto(previewURL.href)
    expect(guestResponse!.status()).toBe(200)
    await expect(guest.getByRole('heading', { name: 'Cliff Cabin', level: 1, exact: true })).toBeVisible()
    await expect(guest.locator('section[aria-label="Meet your host"]').getByText('Cliff Cabin host', { exact: true })).toBeVisible()
    await expect(guest.getByRole('button', { name: 'Check availability', exact: true }).last()).toBeVisible()
    const savedLocation = await call<{ location: { slug: string } }>('get_location', { location_id: location.id })
    expect(savedLocation.error).toBeNull()
    const locationSlug = savedLocation.data!.location.slug
    await expect(guest.locator('header a[href="/locations"], footer a[href="/locations"]')).toHaveCount(0)
    for (const path of ['/locations', `/locations/${locationSlug}`, '/api/public/page?page=locations&datasets=location']) {
      const removed = await readLocalTenant(anonymousListing.request, slug, path)
      await expectStatus(removed, 404)
    }
    // The home's pin, shared as the general location (the default): guests see its area, never the pin.
    await expectStatus(await request.patch(`/api/dashboard/stay-homes/${productId}?org=${slug}`, { headers, data: { latitude: 8.0326, longitude: 98.8225 } }), 200)
    const homesIndex = await guest.goto(new URL('/stays', previewURL).href)
    expect(homesIndex!.status()).toBe(200)
    const homeCard = guest.locator(`main article a[href="/stays/${pricedProduct.data!.product.slug}"]`)
    await expect(homeCard.getByRole('heading', { name: 'Cliff Cabin', exact: true })).toBeVisible()
    await expect(homeCard).toContainText(/150(?:\.00)?/)
    await expect(homeCard).not.toContainText('Unavailable')
    await expect(guest.locator('header a[href^="/locations"], footer a[href^="/locations"]')).toHaveCount(0)
    await homeCard.click()
    await expect(guest.getByRole('button', { name: 'Check availability', exact: true }).last()).toBeVisible()
    // The page and its JSON carry the area around the pin and never the pin itself; the area is the one the host's sharing preview draws.
    expect(await guest.content()).not.toMatch(/8\.0326|98\.8225/)
    const stayRead = await readLocalTenant(anonymousListing.request, slug, `/api/public/stays/${pricedProduct.data!.product.slug}`)
    await expectStatus(stayRead, 200)
    const stayText = await stayRead.text()
    expect(stayText).not.toMatch(/8\.0326|98\.8225/)
    const [stayLocation] = (JSON.parse(stayText) as { locations: Array<{ id: string; latitude: number | null; longitude: number | null; public_area: unknown }> }).locations.filter(entry => entry.id === location.id)
    expect(stayLocation).toBeDefined()
    const sharing = await request.get(listingScreenEndpoint(slug, productId, 'location/sharing'))
    await expectStatus(sharing, 200)
    const previewPin = JSON.parse(((await sharing.json()) as CatalogScreenDocument).fields.find(field => field.key === 'preview')!.value) as { latitude: number; longitude: number }
    const area = publicArea(previewPin)
    expect(stayLocation).toMatchObject({ latitude: null, longitude: null, public_area: { approximate: true, center: { latitude: area.latitude, longitude: area.longitude }, radius_meters: area.radius_meters } })
    const sitemap = await readLocalTenant(anonymousListing.request, slug, '/sitemap.xml')
    await expectStatus(sitemap, 200)
    expect(await sitemap.text()).not.toContain('/locations')
    const publicNights = new URL(`/api/public/products/${pricedProduct.data!.product.slug}/availability`, previewURL)
    publicNights.searchParams.set('from', localDay(1))
    publicNights.searchParams.set('to', localDay(4))
    const nightsRead = await readLocalTenant(anonymousListing.request, slug, publicNights)
    await expectStatus(nightsRead, 200)
    const calendar = await nightsRead.json() as PublicStayCalendar
    expect(calendar.home).toMatchObject({ currency: 'THB', min_nights: 2, base_price_minor: 150_00 })
    // The public calendar includes the final departure date beside the nights that can be occupied.
    expect(calendar.nights).toEqual([1, 2, 3, 4].map(offset => expect.objectContaining({ date: localDay(offset), available: true, price_minor: 150_00, min_stay_arrival: 2, closed_to_arrival: false, closed_to_departure: false })))
    const checkIn = calendar.nights[0]!.date
    const checkOut = calendar.nights[2]!.date
    const guestDialog = guest.getByRole('dialog').filter({ has: guest.locator('[data-stay-calendar]') })
    await guest.getByRole('button', { name: 'Check availability', exact: true }).last().click()
    await expect(guestDialog).toBeVisible()
    await guestDialog.locator('input[type="date"]').nth(0).fill(checkIn)
    await guestDialog.locator('input[type="date"]').nth(0).press('Tab')
    const quoted = guest.waitForResponse(response => new URL(response.url()).pathname === `/api/public/products/${pricedProduct.data!.product.slug}/quote` && response.request().method() === 'GET')
    await guestDialog.locator('input[type="date"]').nth(1).fill(checkOut)
    await guestDialog.locator('input[type="date"]').nth(1).press('Tab')
    const quoteRead = await quoted
    await expectStatus(quoteRead, 200)
    const { quote } = await quoteRead.json() as { quote: StayQuote }
    expect(quote).toMatchObject({ product_id: productId, currency: 'THB', check_in_date: checkIn, check_out_date: checkOut, nights: 2, total_minor: 300_00,
      nightly: calendar.nights.slice(0, 2).map(night => ({ date: night.date, price_minor: night.price_minor })) })
    const quotedTotal = new Intl.NumberFormat('en-US', { style: 'currency', currency: quote.currency }).format(quote.total_minor / 100)
    await expect(guestDialog.getByRole('heading', { name: '2 nights', exact: true })).toBeVisible()
    await guestDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(guestDialog).toBeHidden()
    await expect(guest.getByRole('button', { name: 'THB 300 for 2 nights', exact: true })).toBeVisible()
    await expect(guest.getByRole('button', { name: 'THB 300 for 2 nights', exact: true })).toHaveText('THB 300 for 2 nights')
    await expect(guest.locator('#consultations').getByText('Total', { exact: true })).toHaveCount(0)
    await guest.getByRole('button', { name: 'THB 300 for 2 nights', exact: true }).click()
    const priceDetails = guest.getByRole('dialog').filter({ has: guest.getByRole('heading', { name: 'Price details', exact: true }) })
    await expect.poll(async () => (await priceDetails.boundingBox())!.x).toBeGreaterThan(720)
    await expect(priceDetails.getByText(quotedTotal, { exact: true })).toHaveCount(2)
    await expect(priceDetails.getByText('2 nights x THB 150.00', { exact: true })).toBeVisible()
    await expect(priceDetails.getByText(/discount|monthly payments/i)).toHaveCount(0)
    await priceDetails.getByRole('button', { name: 'Close', exact: true }).click()
    // The booking card offers both rates with their totals; choosing non-refundable prices the stay 10% less, under its own terms.
    expect(quote.rates).toEqual([{ rate: 'refundable', cancellation_policy: 'flexible', total_minor: 300_00 }, { rate: 'non_refundable', cancellation_policy: 'non_refundable', total_minor: 270_00 }])
    const rates = guest.getByTestId('stay-rate-choice')
    await expect(rates.getByRole('radio', { name: /^Flexible.*THB 300\.00/ })).toHaveAttribute('aria-checked', 'true')
    const nonRefundableQuoted = guest.waitForResponse(response => new URL(response.url()).pathname === `/api/public/products/${pricedProduct.data!.product.slug}/quote` && new URL(response.url()).searchParams.get('rate') === 'non_refundable')
    // The rates are a radio group: the arrow key moves the choice, as on the site's other radio groups.
    await expect(rates.getByRole('radio', { name: /^Non-refundable.*THB 270\.00/ })).toBeVisible()
    await rates.getByRole('radio', { name: /^Flexible/ }).focus()
    // Reka checks the radio the arrow focused while the key is down, as a person's key press is.
    await guest.keyboard.down('ArrowDown')
    const nonRefundableRead = await nonRefundableQuoted
    await guest.keyboard.up('ArrowDown')
    await expectStatus(nonRefundableRead, 200)
    expect((await nonRefundableRead.json() as { quote: StayQuote }).quote).toMatchObject({ rate: 'non_refundable', cancellation_policy: 'non_refundable', total_minor: 270_00 })
    await expect(rates.getByRole('radio', { name: /^Non-refundable/ })).toHaveAttribute('aria-checked', 'true')
    await expect(guest.getByRole('button', { name: 'THB 270 for 2 nights', exact: true })).toBeVisible()
    // The guest reads each rate's terms addressed to them, as Airbnb's booking card; the host's editor keeps its own wording.
    await expect(rates.getByText('Get a full refund if you cancel up to a day before check-in.', { exact: true })).toBeVisible()
    await expect(rates.getByText(/Get a full refund if you cancel within 24 hours of confirmation.*Otherwise, your reservation is non-refundable/)).toBeVisible()
    const desktop = guest.viewportSize()!
    // On a phone the rates are in the price details drawer the booking bar opens.
    await guest.setViewportSize({ width: 375, height: 812 })
    await guest.getByRole('button', { name: 'THB 270 for 2 nights', exact: true }).click()
    const drawer = guest.getByRole('dialog').filter({ has: guest.getByRole('heading', { name: 'Price details', exact: true }) })
    const drawerRates = drawer.getByTestId('stay-rate-choice')
    await expect(drawerRates.getByText('Get a full refund if you cancel up to a day before check-in.', { exact: true })).toBeVisible()
    await drawerRates.scrollIntoViewIfNeeded()
    await guest.screenshot({ path: testInfo.outputPath('stay-rate-choice-375.png') })
    await guest.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await guest.setViewportSize(desktop)
    await page.goto(`${publicationPath}/availability`)
    const availability = page.locator('#dashboard-panel-product-availability')
    const acceptBookings = availability.getByRole('switch', { name: 'Accept bookings', exact: true })
    await expect(acceptBookings).toBeChecked()
    await acceptBookings.click()
    await expect(acceptBookings).not.toBeChecked()
    // Commit through the real server, then fail its response: re-reading an
    // already-saved choice must still leave a visible, actionable retry.
    const availabilityFailure = 'Availability was saved, but its completion response failed.'
    const interceptAvailability = (url: URL) => url.pathname === productEndpoint
    await page.route(interceptAvailability, async route => {
      if (route.request().method() !== 'PATCH') return await route.continue()
      const upstream = await route.fetch()
      await expectStatus(upstream, 200)
      expect((await upstream.json() as { product: Product }).product.active).toBe(false)
      await route.fulfill({ response: upstream, status: 503, json: { error: availabilityFailure, data: { code: 'POST_WRITE_COMPLETION_FAILED', committed: true, product_id: productId, reason: availabilityFailure } } })
    })
    const committedFailure = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === productEndpoint)
    await availability.getByRole('button', { name: 'Save', exact: true }).click()
    const failedAvailabilityResponse = await committedFailure
    expect(failedAvailabilityResponse.status()).toBe(503)
    expect(await failedAvailabilityResponse.json()).toMatchObject({ data: { committed: true, reason: availabilityFailure } })
    await expect(availability.getByText('Availability was saved, but the editor couldn’t finish updating.', { exact: true })).toBeVisible()
    await expect(availability.getByText(availabilityFailure, { exact: true })).toHaveCount(0)
    await expect(acceptBookings).not.toBeChecked()
    await expect(availability.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
    const pausedProduct = await call<{ product: Product }>('get_product', { product_id: productId })
    expect(pausedProduct.error).toBeNull()
    expect(pausedProduct.data!.product).toMatchObject({ active: false, name: pricedProduct.data!.product.name, details: pricedProduct.data!.product.details })
    expect(pausedProduct.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(true)
    expect(availabilityBodies).toEqual([{ active: false }])
    await page.unroute(interceptAvailability)
    const availabilitySaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === productEndpoint)
    await availability.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await availabilitySaved).status()).toBe(200)
    await expect(page).toHaveURL(`${baseURL}${publicationPath}`)
    expect(availabilityBodies).toEqual([{ active: false }, { active: false }])
    const pausedResponse = await guest.reload()
    expect(pausedResponse!.status()).toBe(200)
    await expect(guest.getByRole('heading', { name: 'Cliff Cabin', level: 1, exact: true })).toBeVisible()
    await expect(guest.getByText('Temporarily unavailable', { exact: true }).last()).toBeVisible()
    await expect(guest.getByRole('button', { name: /^(Check availability|Reserve|Send enquiry)$/ })).toHaveCount(0)
    const pausedRead = await readLocalTenant(anonymousListing.request, slug, previewURL.pathname.replace(/^\/stays\//, '/api/public/stays/'))
    await expectStatus(pausedRead, 200)
    expect((await pausedRead.json() as { product: Product }).product).toMatchObject({ name: 'Cliff Cabin', active: false })

    await page.goto(`${publicationPath}/visibility`)
    await visibility.getByText('Not published', { exact: true }).click()
    const hiddenSaved = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === publicationEndpoint)
    await visibility.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await hiddenSaved).status()).toBe(200)
    await expect(page).toHaveURL(`${baseURL}${publicationPath}`)
    await expect(savedVisibility).toContainText('Publish listing')
    await expect(savedVisibility).toContainText('Show on your website')
    const hiddenProduct = await call<{ product: Product }>('get_product', { product_id: productId })
    expect(hiddenProduct.error).toBeNull()
    expect(hiddenProduct.data!.product).toMatchObject({ active: false, name: pricedProduct.data!.product.name, details: pricedProduct.data!.product.details })
    expect(hiddenProduct.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(false)
    const hiddenResponse = await guest.reload()
    expect(hiddenResponse!.status()).toBe(404)
    await expect(guest.getByRole('heading', { name: 'Cliff Cabin', level: 1, exact: true })).toHaveCount(0)
    await page.goto(`${publicationPath}/availability`)
    await availability.getByRole('switch', { name: 'Accept bookings', exact: true }).click()
    const resumed = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === productEndpoint)
    await availability.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await resumed).status()).toBe(200)
    await expect(page).toHaveURL(`${baseURL}${publicationPath}`)
    const restoredListing = await call<{ product: Product }>('get_product', { product_id: productId })
    expect(restoredListing.error).toBeNull()
    expect(restoredListing.data!.product.active).toBe(true)
    expect(restoredListing.data!.product.publications.find(item => item.organization_id === organizationId)!.published).toBe(false)
    expect(publicationBodies).toEqual([{ published: true }, { published: true }, { published: false }])
    expect(availabilityBodies).toEqual([{ active: false }, { active: false }, { active: true }])

    await page.context().addCookies([{ name: 'blawby-language', value: 'de', url: baseURL! }])
    await page.goto(`/dashboard/${slug}/products/${productId}/price/nightly`)
    await nightlyPrice.getByRole('textbox', { name: 'Pro Nacht (THB)', exact: true }).fill('1.234,50')
    await expect(nightlyPrice.getByText('Preis pro Nacht vor Steuern · 1.234,50 ฿', { exact: true })).toBeVisible()
    const germanPriceSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/dashboard/stay-homes/${productId}`)
    await nightlyPrice.getByRole('button', { name: 'Speichern', exact: true }).click()
    await expectStatus(await germanPriceSaved, 200)
    const germanPriceRead = await call<{ product: Product }>('get_product', { product_id: productId })
    expect(germanPriceRead.error).toBeNull()
    expect(germanPriceRead.data!.product.variants[0]!.prices).toContainEqual(expect.objectContaining({ unit_amount: 123450, currency: 'THB' }))
  } finally {
    await anonymousListing.close()
  }
})

test('All Homes draws a guest moved partway through a stay ending on the home they left and going on at the new one', async ({ page, baseURL }, info) => {
  test.setTimeout(180_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Creates an organization; requires isolated local D1')
  const announced: Array<{ type: string; product_id?: string; booking_id?: string | null }> = []
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => { if (payload !== 'pong') announced.push(JSON.parse(String(payload)) as typeof announced[number]) }))
  const { request, headers, slug, organizationId, location, call, productId, ownerMemberId } = await createStayHome(page, baseURL!)
  const lake = await request.post(`/api/editor/organizations/${organizationId}/products`, { headers, data: {
    kind: 'stay', name: 'Lake House', active: true, idempotency_key: `${slug}-lake`, stay: { internal_name: 'Lake House', location_id: location.id, assigned_member_id: ownerMemberId,
      check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 1 },
  } })
  await expectStatus(lake, 201)
  const lakeId = (await lake.json() as { product: { id: string } }).product.id
  // The guest has slept two nights at the cabin and has two to come.
  const booked = await call<{ booking_id: string; version: number }>('create_product_booking', { product_id: productId, idempotency_key: `${slug}-moved`,
    check_in_date: localDay(-2), check_out_date: localDay(2), adults: 2, guest_name: 'Mira Moved', total_minor: 400_00 })
  expect(booked.error).toBeNull()
  const jobs = await request.get(`/api/organizations/${organizationId}/tasks?range=upcoming&assignee=all&kind=turnover`)
  await expectStatus(jobs, 200)
  const checkoutJobs = (await jobs.json() as { sections: Array<{ tasks: Array<{ id: string; booking_id: string | null; product_id: string | null }> }> })
    .sections.flatMap(section => section.tasks).filter(task => task.booking_id === booked.data!.booking_id && task.product_id === productId)
  expect(checkoutJobs).toHaveLength(1)
  const completed = await request.post(`/api/organizations/${organizationId}/tasks/${checkoutJobs[0]!.id}/complete`, { data: {} })
  await expectStatus(completed, 200)
  const completedRead = await request.get(`/api/organizations/${organizationId}/tasks/${checkoutJobs[0]!.id}`)
  await expectStatus(completedRead, 200)
  expect((await completedRead.json()).task.status).toBe('done')
  const moved = await call<{ product_id: string; check_in_date: string; check_out_date: string }>('move_stay', { booking_id: booked.data!.booking_id, version: booked.data!.version, product_id: lakeId })
  expect(moved.error).toBeNull()
  expect(moved.data).toMatchObject({ product_id: lakeId, check_in_date: localDay(-2), check_out_date: localDay(2) })
  // An open dashboard reads its screen again on each change it is told of. The move's own, which the queue delivers up to a second later and ends
  // with its conversation's update, arrive here, before the calendar opens and its reads are counted.
  await expect.poll(() => {
    const at = announced.findIndex(event => event.type === 'stay.changed' && event.product_id === lakeId && event.booking_id === booked.data!.booking_id)
    return at === -1 ? [] : announced.slice(at).map(event => event.type)
  }, { timeout: 15_000 }).toContain('MESSAGE_UPDATE')
  // Read back through the calendar: the slept nights stay on the cabin, the nights to come are the lake's.
  const cabinCalendar = await call<{ stays: Array<{ booking_id: string }>; segments: Array<{ booking_id: string; product_id: string; check_in_date: string; check_out_date: string; continues_to: boolean }> }>('get_stay_calendar', { product_id: productId, from: localDay(-3), to: localDay(3) })
  expect(cabinCalendar.data!.segments).toEqual([expect.objectContaining({ booking_id: booked.data!.booking_id, product_id: productId, check_in_date: localDay(-2), check_out_date: localDay(0), continues_from: false, continues_to: true })])
  // `stays` is one entry per stay at the home it is at now: the moved stay is the lake's, not the cabin's.
  expect(cabinCalendar.data!.stays.map(stay => stay.booking_id)).not.toContain(booked.data!.booking_id)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/dashboard/${slug}/calendar?view=homes&from=${localDay(-3)}`)
  const grid = page.getByTestId('all-homes-grid')
  // The stay's part on the cabin ends on the move date, and its part on the lake goes on from it; each names its home.
  await expect(grid.getByTestId(`stay-${booked.data!.booking_id}:0`)).toHaveAccessibleName(/^Cliff Cabin, .*Mira Moved$/)
  await expect(grid.getByTestId(`stay-${booked.data!.booking_id}:1`)).toHaveAccessibleName(/^Lake House, .*Mira Moved$/)
  await expect(grid.getByTestId(`stay-${booked.data!.booking_id}`)).toHaveCount(0)
  // The grid opens on dates that end where the stay does. Reading on from its checkout morning keeps both parts drawn and reads nothing again.
  const from = localDay(2 - ALL_HOMES_VISIBLE_DESKTOP_DAYS)
  await page.goto(`/dashboard/${slug}/calendar?view=homes&from=${from}`)
  const parts = [0, 1].map(part => grid.getByTestId(`stay-${booked.data!.booking_id}:${part}`))
  for (const part of parts) await expect(part).toBeInViewport()
  const read: string[] = []
  page.on('request', sent => {
    const url = new URL(sent.url())
    if (url.pathname === '/api/dashboard/bookings/calendar' && url.searchParams.get('unit') === 'nights') read.push(`${url.searchParams.get('from')} ${url.searchParams.get('to')}`)
  })
  const [first, second] = await Promise.all([from, localDay(3 - ALL_HOMES_VISIBLE_DESKTOP_DAYS)].map(day => page.getByTestId(`calendar-day-${day}`).boundingBox()))
  await grid.hover()
  for (const day of [2, 3]) {
    await page.mouse.wheel(second!.x - first!.x, 0)
    await expect(grid.getByTestId(`night-${productId}-${localDay(day)}`)).toBeInViewport()
    await expect(grid.getByTestId(`night-${productId}-${localDay(day)}`)).not.toHaveText('…')
    for (const part of parts) await expect(part).toBeInViewport()
  }
  expect(read).toEqual([2, 3].map(day => `${localDay(day)} ${localDay(day + 1)}`))
  await page.screenshot({ path: info.outputPath('calendar-moved-stay-after-checkout-read.png') })
  const arrival = await call<{ booking_id: string }>('create_product_booking', { product_id: productId, idempotency_key: `${slug}-after-move`,
    check_in_date: localDay(0), check_out_date: localDay(2), adults: 1, guest_name: 'Next Guest', total_minor: 400_00 })
  expect(arrival.error).toBeNull()
  const detail = await call<{ record: { readiness: { task_id: string; state: string } | null } }>('get_product_booking', { booking_id: arrival.data!.booking_id })
  expect(detail.error).toBeNull()
  expect(detail.data!.record.readiness).toMatchObject({ state: 'not_cleaned' })
  expect(detail.data!.record.readiness!.task_id).not.toBe(checkoutJobs[0]!.id)
  const clean = await request.get(`/api/organizations/${organizationId}/tasks/${detail.data!.record.readiness!.task_id}`)
  await expectStatus(clean, 200)
  expect((await clean.json()).task).toMatchObject({ booking_id: booked.data!.booking_id, product_id: productId, status: 'open' })
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}/bookings/${arrival.data!.booking_id}`)
  await expect(page.getByTestId('catalog-readiness')).toBeVisible()
  await page.screenshot({ path: info.outputPath('reservation-readiness-375.png') })
})


test('a studio listing shows Studio instead of zero bedrooms', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { request, headers, slug, productId } = await createStayHome(page, baseURL!)
  const saved = await request.patch(`/api/dashboard/stay-homes/${productId}?org=${slug}`, {
    headers, data: { bedrooms: 0, beds: 1, bathrooms: 1 },
  })
  await expectStatus(saved, 200)
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}/products/${productId}`)
  await expect(page.getByTestId('catalog-rooms')).toContainText('Studio · 1 bed · 1 bath')
  await page.getByTestId('catalog-rooms').scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-studio-375.png') })
})

test('a home with or without a check-in method saves and shows its instructions', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { request, slug, productId } = await createStayHome(page, baseURL!)
  await page.setViewportSize({ width: 375, height: 844 })
  const checkIn = `/dashboard/${slug}/products/${productId}/check-in-method`
  // A home with no method yet, as an imported one, still saves its instructions.
  expect((await (await request.get(`/api/dashboard/stay-homes/${productId}?org=${slug}&view=editor`)).json()).home.check_in_method).toBeNull()
  await page.goto(`${checkIn}/instructions`)
  await page.getByRole('textbox', { name: 'Check-in instructions', exact: true }).fill('Ring the bell at the gate.')
  await commitListingLeaf(page)
  await expect(page).toHaveURL(url => url.pathname === checkIn)
  await page.reload()
  await expect(page.getByTestId('catalog-check-in-instructions')).toContainText('Ring the bell at the gate.')
  const unset = await request.get(`/api/dashboard/stay-homes/${productId}?org=${slug}&view=editor`)
  await expectStatus(unset, 200)
  expect((await unset.json()).home).toMatchObject({ check_in_method: null, check_in_instructions: 'Ring the bell at the gate.' })
  // The check-in photos as the instructions sheet reads them, a different path from the save.
  const photoIds = async () => {
    const read = await request.get(listingScreenEndpoint(slug, productId, 'check-in-method/instructions'))
    await expectStatus(read, 200)
    return ((await read.json()) as CatalogScreenDocument).fields.find(field => field.key === 'check_in_photo_ids')!.values
  }
  const photosBefore = await photoIds()
  // The method and the instructions are separate sheets: choosing a method keeps the saved instructions and photos.
  await page.goto(`${checkIn}/method`)
  await page.getByRole('radio', { name: 'Lockbox', exact: true }).click()
  await commitListingLeaf(page)
  await expect(page).toHaveURL(url => url.pathname === checkIn)
  const methodSaved = await request.get(`/api/dashboard/stay-homes/${productId}?org=${slug}&view=editor`)
  await expectStatus(methodSaved, 200)
  expect((await methodSaved.json()).home).toMatchObject({ check_in_method: 'lockbox', check_in_instructions: 'Ring the bell at the gate.' })
  expect(await photoIds()).toEqual(photosBefore)
  // Saving the instructions keeps the chosen method.
  await page.goto(`${checkIn}/instructions`)
  await page.getByRole('textbox', { name: 'Check-in instructions', exact: true }).fill('Collect the key beside the entrance.')
  await commitListingLeaf(page)
  await expect(page).toHaveURL(url => url.pathname === checkIn)
  await page.reload()
  await expect(page.getByTestId('catalog-check-in-method-choice')).toContainText('Lockbox')
  await expect(page.getByTestId('catalog-check-in-instructions')).toContainText('Collect the key beside the entrance.')
  const reloaded = await request.get(`/api/dashboard/stay-homes/${productId}?org=${slug}&view=editor`)
  await expectStatus(reloaded, 200)
  expect((await reloaded.json()).home).toMatchObject({ check_in_method: 'lockbox', check_in_instructions: 'Collect the key beside the entrance.' })
  await page.screenshot({ path: testInfo.outputPath('listing-editor-row-05-check-in-method-375.png'), animations: 'disabled' })
})

test('a home saves the Featured choice only when it changes', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { slug, productId, call } = await createStayHome(page, baseURL!)
  await page.setViewportSize({ width: 375, height: 844 })
  const featured = `/dashboard/${slug}/products/${productId}/attributes/featured`
  const before = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(before.error).toBeNull()
  await page.goto(featured)
  // The saved choice unchanged is nothing to save, so the details stay exactly as they were.
  await expect(page.getByRole('radio', { name: 'Not featured', exact: true })).toBeChecked()
  await expect(page.getByRole('dialog').last().getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  const untouched = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(untouched.error).toBeNull()
  expect(untouched.data!.product.details).toEqual(before.data!.product.details)
  await page.getByRole('radio', { name: 'Featured', exact: true }).click()
  await commitListingLeaf(page)
  await expect(page).toHaveURL(url => url.pathname === `/dashboard/${slug}/products/${productId}`)
  const savedFeature = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(savedFeature.error).toBeNull()
  expect(savedFeature.data!.product.details.featured).toBe(true)
  await page.goto(featured)
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Featured', exact: true })).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-row-09-featured-375.png'), animations: 'disabled' })
})

test('a host adds, describes and moves a home photo', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { request, headers, slug, productId, call, organizationId } = await createStayHome(page, baseURL!)
  await page.setViewportSize({ width: 375, height: 844 })
  const base = `/dashboard/${slug}/products/${productId}`
  const pixels = await readFile('tests/e2e/seed/media/room.avif')
  const uploaded = await request.post(`/api/editor/organizations/${organizationId}/media/upload`, { headers,
    multipart: { image: { name: 'listing-photo.avif', mimeType: 'image/avif', buffer: pixels } } })
  await expectStatus(uploaded, 200)
  const asset = await uploaded.json()
  await page.goto(`${base}/photo/add`)
  await page.getByRole('radio').last().click()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-row-02-add-photos-375.png') })
  await commitListingLeaf(page, 201)
  await expect(page).toHaveURL(url => url.pathname === `${base}/photo/photos`)
  await page.reload()
  await expect(page.locator('#dashboard-panel-product-all-photos img').first()).toBeVisible()
  const attached = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(attached.error).toBeNull()
  expect(attached.data!.product.image?.asset_id).toBe(asset.asset_id)
  await page.goto(`${base}/photo/add`)
  const browseUpload = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/media/upload'))
  const browse = page.waitForEvent('filechooser')
  await page.locator('#dashboard-panel-product-photo-add').getByRole('button', { name: 'Add photos', exact: true }).click()
  await (await browse).setFiles({ name: 'grounds.avif', mimeType: 'image/avif', buffer: await readFile('tests/e2e/seed/media/venue.avif') })
  const browseResponse = await browseUpload
  await expectStatus(browseResponse, 200)
  const browsedAsset = await browseResponse.json()
  await commitListingLeaf(page, 201)
  await expect(page).toHaveURL(url => url.pathname === `${base}/photo/photos`)
  await page.reload()
  await expect(page.locator('#dashboard-panel-product-all-photos img')).toHaveCount(2)
  const browsed = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(browsed.error).toBeNull()
  expect(browsed.data!.product.gallery.map(photo => photo.asset_id)).toContain(browsedAsset.asset_id)
  await page.screenshot({ path: testInfo.outputPath('listing-editor-row-02-uploaded-photos-375.png') })

  const detail = `${base}/photo/photos/${asset.asset_id}`
  await page.goto(detail)
  await page.getByRole('textbox', { name: 'Visual description', exact: true }).fill('A bright room with a welcoming entrance.')
  await commitListingLeaf(page)
  await page.goto(detail)
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Visual description', exact: true })).toHaveValue('A bright room with a welcoming entrance.')
  await expect(page.getByRole('img').first()).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-row-03-photo-detail-375.png') })

  await page.setViewportSize({ width: 1440, height: 900 })
  const additional = `${base}/photo/additional-photos`
  const from = new URLSearchParams({ from: additional.split('/').slice(3).join('/') })
  const photoAddress = `${base}/photo/photos/${browsedAsset.asset_id}`
  const detailPanel = page.locator('#dashboard-panel-product-photo-detail')
  const chooser = page.locator('#dashboard-panel-product-photo-room')
  const grid = page.locator('#dashboard-panel-product-additional-photos')
  const photo = grid.getByRole('link', { name: 'Photo 2', exact: true })
  const chooseRoom = detailPanel.getByRole('link', { name: /^Choose a room or space/ })
  const back = detailPanel.getByRole('link', { name: 'Back', exact: true })
  await page.goto(additional)
  await photo.click()
  await chooseRoom.click()
  await expect(page).toHaveURL(new URL(`${photoAddress}/room?${from}`, baseURL).href)
  await expect(detailPanel.getByRole('heading', { name: 'Photo 2' })).toBeVisible()
  await expect(back).toHaveAttribute('href', additional)
  await chooser.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page).toHaveURL(new URL(`${photoAddress}?${from}`, baseURL).href)
  await chooseRoom.click()
  await detailPanel.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page).toHaveURL(new URL(additional, baseURL).href)
  await photo.click()
  await back.click()
  await expect(page).toHaveURL(new URL(additional, baseURL).href)
  await expect(photo).toBeVisible()
  const all = `${base}/photo/photos`
  await page.goto(all)
  await page.locator('#dashboard-panel-product-all-photos').getByRole('link', { name: 'Photo 2', exact: true }).click()
  await back.click()
  await expect(page).toHaveURL(new URL(all, baseURL).href)

  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`${detail}/room`)
  await page.getByRole('radio', { name: /^Add new Bedroom$/i }).click()
  await commitListingLeaf(page)
  await page.reload()
  const movedPhoto = await call<{ product: Product }>('get_product', { product_id: productId })
  expect(movedPhoto.error).toBeNull()
  expect(movedPhoto.data!.product.stay!.photo_rooms).toContainEqual(expect.objectContaining({ type: 'bedroom', photo_ids: [asset.asset_id] }))
})

test('the home team shows the host portrait and figures', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { request, headers, slug, productId, call, organizationId } = await createStayHome(page, baseURL!)
  await page.setViewportSize({ width: 375, height: 844 })
  const base = `/dashboard/${slug}/products/${productId}`
  const identity = await request.get('/api/auth/get-session')
  const previous = (await identity.json()).user
  try {
    const portraitUpload = await request.post(`/api/editor/organizations/${organizationId}/media/upload`, { headers, multipart: { image: { name: 'portrait.avif', mimeType: 'image/avif', buffer: await readFile('tests/e2e/seed/media/portrait.avif') } } })
    await expectStatus(portraitUpload, 200)
    const portraitAsset = await portraitUpload.json()
    const portrait = await request.post('/api/auth/update-user', { headers, data: { image: portraitAsset.public_url } })
    await expectStatus(portrait, 200)
    const booking = await call('create_product_booking', { product_id: productId, idempotency_key: `${slug}-host-history`,
      check_in_date: localDay(-45), check_out_date: localDay(-43), adults: 1, guest_name: 'Sample Guest', total_minor: 20000 })
    expect(booking.error).toBeNull()
    await page.goto(`${base}/team`)
    await page.reload()
    const card = page.getByTestId('profile-stat-card')
    await expect(card.locator('img')).toHaveAttribute('src', new URL(portraitAsset.public_url, baseURL).href)
    // Hosting tenure shows from the first month, so the stay began more than a month ago.
    await expect(page.getByTestId('profile-figure-0')).toContainText('Months hosting')
    const account = await request.get('/api/auth/get-session')
    expect((await account.json()).user.image).toBe(portraitAsset.public_url)
    await page.screenshot({ path: testInfo.outputPath('listing-editor-row-01-about-host-375.png') })
  } finally {
    const restored = await request.post('/api/auth/update-user', { headers, data: { image: previous.image } })
    await expectStatus(restored, 200)
  }
})

test('a home saves its description and short introduction on separate leaves', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { slug, productId, call } = await createStayHome(page, baseURL!)
  await page.setViewportSize({ width: 375, height: 844 })
  const base = `/dashboard/${slug}/products/${productId}`
  for (const [leaf, label, value, key] of [
    ['description/listing-description', 'Listing description', 'A peaceful home with space to unwind.', 'description'],
    ['description/tagline', 'Short introduction', 'A peaceful retreat.', 'tagline'],
  ] as const) {
    await page.goto(`${base}/${leaf}`)
    await expect(page.getByRole('textbox')).toHaveCount(1)
    await page.getByRole('textbox', { name: label, exact: true }).fill(value!)
    await commitListingLeaf(page)
    const read = await call<{ product: Product }>('get_product', { product_id: productId })
    expect(read.error).toBeNull()
    expect(key === 'description' ? read.data!.product.description : read.data!.product.details.tagline).toBe(value)
    await page.goto(`${base}/${leaf}`)
    await page.reload()
    await expect(page.getByRole('textbox', { name: label, exact: true })).toHaveValue(value!)
    await page.screenshot({ path: testInfo.outputPath(`listing-editor-row-08-home-${key}-375.png`) })
  }
})

test('weekly and monthly discounts show the resulting price', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { slug, productId, call } = await createStayHome(page, baseURL!)
  await page.setViewportSize({ width: 375, height: 844 })
  const base = `/dashboard/${slug}/products/${productId}`
  await page.goto(`${base}/price/nightly`)
  await page.getByRole('textbox', { name: 'Per night (THB)', exact: true }).fill('150')
  await commitListingLeaf(page)
  for (const duration of ['weekly', 'monthly']) {
    await page.goto(`${base}/price/${duration}`)
    await page.getByRole('textbox', { name: 'Discount (%)', exact: true }).fill('20')
    await expect(page.getByTestId('figure-result')).toContainText(duration === 'weekly' ? '840' : '3,360')
    await page.getByRole('textbox', { name: 'Discount (%)', exact: true }).fill('10')
    await expect(page.getByTestId('figure-result')).toContainText(duration === 'weekly' ? '945' : '3,780')
    await commitListingLeaf(page)
    const read = await call<{ product: Product }>('get_product', { product_id: productId })
    expect(read.error).toBeNull()
    expect(read.data!.product.stay!.calendar_rules!.pricing_rules).toContainEqual(expect.objectContaining({ price_change: 10, threshold_one: duration === 'weekly' ? 7 : 28 }))
    await page.goto(`${base}/price/${duration}`)
    await page.reload()
    await expect(page.getByRole('textbox', { name: 'Discount (%)', exact: true })).toHaveValue('10')
    await expect(page.getByText(/135.*per night|per night.*135/)).toBeVisible()
    await expect(page.getByTestId('figure-result')).toContainText(duration === 'weekly' ? '945' : '3,780')
    await page.screenshot({ path: testInfo.outputPath(`listing-editor-row-06-${duration}-discount-375.png`) })
  }
})


test('guided home setup exits to its business Catalog on direct loads and resumes every saved step', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(240_000)
  const { request, headers, slug } = await createStayHome(page, baseURL!)
  const catalog = `/dashboard/${slug}/products?kind=stay`
  const setup = `/dashboard/${slug}/products/new?kind=stay&setup=guided`
  const api = `/api/dashboard/stay-homes/setup?org=${slug}`
  const context = page.context()
  await page.close()
  page = await context.newPage()
  await page.setViewportSize({ width: 375, height: 844 })
  const setupPage = await page.goto(setup)
  expect(setupPage?.status()).toBe(200)
  expect(setupPage!.headers()['x-d1-batch-count']).toBe('1')
  expect(setupPage!.headers()['x-d1-round-trip-count']).toBe('1')
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  await expect(page).toHaveURL(new URL(catalog, baseURL).href)
  await expect(page.getByRole('link', { name: /Continue your listing/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('listing-editor-setup-empty-exit-375.png') })
  const calendar = `/dashboard/${slug}/calendar`
  await page.goto(`${setup}&${new URLSearchParams({ return_to: calendar })}`)
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  await expect(page).toHaveURL(new URL(calendar, baseURL).href)
  await expect(page.getByRole('link', { name: 'Cliff Cabin', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-calendar-exit-375.png') })
  const read = async () => {
    const response = await request.post(api, { headers, data: {} })
    await expectStatus(response, 200)
    return await response.json() as { steps: Array<{ id: string; title: string }>; defaults: Record<string, unknown>; draft: { revision: string; idempotency_key: string; answers: Record<string, unknown> } | null }
  }
  let flow = await read()
  expect(flow.draft).toBeNull()
  await page.route('**/api/dashboard/google-places/autocomplete', route => route.fulfill({ json: { suggestions: [{ google_place_id: 'studio-address', name: 'Ocean Avenue', address_label: 'Santa Monica' }] } }))
  await page.route('**/api/dashboard/google-places/details', route => route.fulfill({ json: { address: { regionCode: 'US', addressLines: ['100 Ocean Avenue'], locality: 'Santa Monica', administrativeArea: 'California', postalCode: '90401' }, timezone: 'America/Los_Angeles', latitude: 34.01, longitude: -118.49 } }))
  await page.goto(setup)
  const addressSearch = page.getByRole('searchbox', { name: 'Enter your address', exact: true })
  await expect(addressSearch).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Street address', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await captureWholePage(page, testInfo.outputPath('account-setup-home-address-new-375.png'))
  const located = page.getByRole('button', { name: 'Use my current location', exact: true })
  await context.clearPermissions()
  await context.grantPermissions([])
  await located.click()
  await expect(page.getByText('Location access was declined; you can still search for your address.', { exact: true })).toBeVisible()
  await context.setGeolocation({ latitude: 34.01, longitude: -118.49 })
  await context.grantPermissions(['geolocation'])
  const [lookup] = await Promise.all([page.waitForRequest('**/api/dashboard/google-places/details'), located.click()])
  expect(lookup.postDataJSON()).toMatchObject({ latitude: 34.01, longitude: -118.49, purpose: 'address' })
  await expect(page.getByRole('heading', { name: 'Confirm your address', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Street address', exact: true })).toHaveValue('100 Ocean Avenue')
  await context.clearPermissions()
  await page.goto(setup)
  await addressSearch.fill('Ocean Avenue')
  await expect(page.getByRole('button', { name: 'Enter address manually', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ocean Avenue Santa Monica', exact: true })).toBeVisible()
  await captureWholePage(page, testInfo.outputPath('account-setup-home-address-suggestions-375.png'))
  await page.getByRole('button', { name: 'Ocean Avenue Santa Monica', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Confirm your address', exact: true })).toBeVisible()
  await captureWholePage(page, testInfo.outputPath('account-setup-home-address-us-375.png'))
  await expect(page.getByRole('textbox', { name: 'ZIP code', exact: true })).toHaveValue('90401')
  await page.getByRole('textbox', { name: 'Apt, suite, unit (if applicable)', exact: true }).fill('Unit 4')
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  await expect(page).toHaveURL(new URL(catalog, baseURL).href)
  await expect(page.getByRole('link', { name: /Continue your listing/ })).toContainText('100 Ocean Avenue')
  await page.getByRole('link', { name: /Continue your listing/ }).click()
  await expect(page).toHaveURL(new URL(setup, baseURL).href)
  await expect(page.getByRole('textbox', { name: 'Street address', exact: true })).toHaveValue('100 Ocean Avenue')
  await expect(page.getByRole('textbox', { name: 'Apt, suite, unit (if applicable)', exact: true })).toHaveValue('Unit 4')
  const placed = (await read()).draft!.answers
  expect(placed).toMatchObject({ address: '100 Ocean Avenue', latitude: 34.01, longitude: -118.49 })
  // Another street is another place: the pin saved for the old one goes with it.
  await page.getByRole('textbox', { name: 'Street address', exact: true }).fill('200 Ocean Avenue')
  await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
  await expect(page).toHaveURL(new URL(catalog, baseURL).href)
  flow = await read()
  expect(flow.draft!.answers).toMatchObject({ address: '200 Ocean Avenue' })
  expect(flow.draft!.answers).not.toHaveProperty('latitude')
  flow.draft!.answers = placed
  const key = flow.draft?.idempotency_key ?? crypto.randomUUID()
  // The photos step is one of the steps walked below, so its five-photo rule is checked.
  expect(flow.steps.map(step => step.id)).toContain('photos')
  for (const step of flow.steps) {
    const saved = await request.post(api, { headers, data: { step: step.id, action: 'exit', idempotency_key: key,
      ...(flow.draft ? { revision: flow.draft.revision } : {}), answers: { ...flow.defaults, ...flow.draft?.answers, address_query: 'Ocean Avenue', amenities: [], photo_ids: [] } } })
    await expectStatus(saved, 200)
    for (const entrance of ['direct', 'catalog']) {
      if (entrance === 'direct') {
        await page.close()
        page = await context.newPage()
        await page.setViewportSize({ width: 375, height: 844 })
        await page.goto(setup)
      } else {
        await page.goto(catalog)
        await page.getByRole('link', { name: /Continue your listing/ }).click()
      }
      const introductions: Record<string, string> = { property: 'Tell us about your place', amenities: 'Make it stand out', booking: 'Finish up and publish' }
      if (introductions[step.id]) {
        await expect(page.getByRole('heading', { name: introductions[step.id], exact: true })).toBeVisible()
        await expect.poll(() => page.getByTestId('setup-introduction-art').locator('img').evaluate(element => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0)).toBe(true)
        await page.screenshot({ path: testInfo.outputPath(`account-setup-stage-${step.id}-${entrance}-375.png`) })
        await page.getByRole('button', { name: 'Next', exact: true }).click()
      }
      if (step.id === 'discounts') {
        for (const [field, percent] of [['last_minute_percent', '7%'], ['weekly_percent', '10%'], ['monthly_percent', '20%']]) await expect(page.getByTestId(`percent-card-answers.${field}_enabled`).getByText(percent!, { exact: true })).toBeVisible()
        if (entrance === 'direct') await page.screenshot({ path: testInfo.outputPath('account-setup-discounts-off-375.png') })
        await expect(page.getByText('New listing promotion', { exact: true })).toHaveCount(0)
        const weekly = page.getByRole('switch', { name: 'Weekly discount', exact: true })
        if (entrance === 'direct') await weekly.check()
        await expect(weekly).toBeChecked()
        await page.screenshot({ path: testInfo.outputPath(`account-setup-discounts-${entrance}-375.png`) })
      }
      // The released apps' search and confirm steps are one step here.
      await expect(page.getByRole('heading', { name: step.id === 'address-search' || step.id === 'address' ? 'Address' : step.title, exact: true })).toBeVisible()
      if (step.id === 'address-search') await page.screenshot({ path: testInfo.outputPath(`account-setup-address-${entrance}-375.png`) })
      if (step.id === 'pricing' && entrance === 'direct') {
        await page.getByText('Friday and Saturday nights', { exact: true }).scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath('listing-editor-setup-pricing-375.png'), animations: 'disabled' })
      }
      if (step.id === 'highlights') {
        for (const name of ['Peaceful', 'Unique']) {
          const choice = page.getByRole('checkbox', { name, exact: true })
          if (entrance === 'direct') await choice.click()
          await expect(choice).toHaveAttribute('aria-checked', 'true')
        }
        await expect(page.getByRole('checkbox', { name: 'Family-friendly', exact: true })).toBeDisabled()
        await expect(page.getByText('Choose up to two highlights to start your description.', { exact: true })).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath(`account-setup-highlights-${entrance}-375.png`) })
      }
      // As Airbnb's host flow: the photos step goes on with five photos; with none, Next stays off and the step says how many it needs.
      if (step.id === 'photos') {
        await expect(page.getByText('You’ll need 5 photos to continue. You can add more or change them later.', { exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
      }
      if (step.id === 'pin') {
        await expect(page.getByTestId('stay-setup-map')).toHaveAttribute('data-map-drawn', 'true', { timeout: 30_000 })
        await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
        await expect(page.getByText('Drag the map to reposition the pin', { exact: true })).toBeVisible()
        await expect(page.getByText("Your address is only shared with guests after they’ve made a reservation.", { exact: true })).toBeVisible()
        await expect(page.getByText('100 Ocean Avenue, Santa Monica, California, 90401, US', { exact: true })).toBeVisible()
        await captureWholePage(page, testInfo.outputPath(`account-setup-pin-${entrance}-375.png`))
      }
      if (step.id === 'visibility') {
        const precise = page.getByRole('switch', { name: 'Show the specific location', exact: true })
        if (entrance === 'direct') await precise.click()
        await expect(precise).toHaveAttribute('aria-checked', 'true')
        await expect(page.getByTestId('stay-setup-map')).toHaveAttribute('data-map-drawn', 'true', { timeout: 30_000 })
        await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath(`account-setup-visibility-${entrance}-375.png`) })
      }
      await page.getByRole('button', { name: 'Save & exit', exact: true }).click()
      await expect(page).toHaveURL(new URL(catalog, baseURL).href)
      await expect(page.getByRole('link', { name: /Continue your listing/ })).toBeVisible()
      if (step.id === 'address-search') await page.screenshot({ path: testInfo.outputPath(`listing-editor-setup-exit-${entrance}-375.png`) })
    }
    flow = await read()
    expect(flow.draft?.answers.address_query).toBe('Ocean Avenue')
    if (step.id === 'address-search') expect(flow.draft?.answers).toMatchObject({ latitude: 34.01, longitude: -118.49 })
    if (step.id === 'highlights') {
      expect(flow.draft?.answers).toMatchObject({ peaceful: 1, unique: 1 })
      const rejected = await request.post(api, { headers, data: { step: step.id, action: 'exit', idempotency_key: flow.draft!.idempotency_key, revision: flow.draft!.revision,
        answers: { ...flow.draft!.answers, amenities: [], photo_ids: [], family_friendly: 1 } } })
      await expectStatus(rejected, 422)
      expect((await read()).draft?.answers).toMatchObject({ peaceful: 1, unique: 1, family_friendly: 0 })
    }
    if (step.id === 'visibility') expect(flow.draft?.answers.stay_map_sharing).toBe('specific')
    if (step.id === 'discounts') expect(flow.draft?.answers).toMatchObject({ weekly_percent_enabled: 1, weekly_percent: 10 })
  }

  // The unfinished listing is removed from its card's menu, asked first.
  await page.goto(catalog)
  await page.getByTestId('catalog-intro').getByRole('button', { name: 'More options', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Remove listing', exact: true }).click()
  const confirm = page.getByRole('dialog')
  await expect(confirm.getByText('Remove this listing?', { exact: true })).toBeVisible()
  await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('listing-editor-setup-remove-375.png'), animations: 'disabled' })
  await confirm.getByRole('button', { name: 'Remove listing', exact: true }).click()
  await expect(page.getByRole('link', { name: /Continue your listing/ })).toHaveCount(0)
  expect((await read()).draft).toBeNull()
})

test('a manager turns on every draft from Catalog after reviewing what they add to the plan', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(180_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Creates an organization; requires isolated local D1')
  const { request, headers, slug, organizationId, location, productId: cabin, ownerMemberId } = await createStayHome(page, baseURL!)
  const owner = await SeedClient.signedIn(baseURL!, findE2eAuthFixture('user-e2e-lodging-host').email, E2E_PASSWORD)
  try {
    await owner.auth('organization/set-active', { organizationId })
    await subscribe(baseURL!, owner, organizationId, 'growth')
  } finally { await owner.dispose() }
  await publishOwnHostProfile(request, baseURL!, organizationId, 'Cliff Cabin host')
  const added = await request.post(`/api/editor/organizations/${organizationId}/products`, { headers, data: {
    kind: 'stay', name: 'Lake House', active: true, idempotency_key: `${slug}-lake`, stay: { internal_name: 'Lake House', location_id: location.id, assigned_member_id: ownerMemberId,
      check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 1 },
  } })
  await expectStatus(added, 201)
  const lake = (await added.json() as { product: { id: string } }).product.id
  for (const id of [cabin, lake]) await expectStatus(await request.patch(`/api/dashboard/stay-homes/${id}?org=${slug}`, { headers, data: { base_price_minor: 150_00 } }), 200)
  for (const id of [cabin, lake]) await addFivePhotos(request, baseURL!, organizationId, id)
  // Each read goes through its own path: the product, the list's document and the plan's count of homes.
  const read = async () => {
    const listed = await Promise.all([cabin, lake].map(async id => {
      const response = await request.get(`/api/editor/organizations/${organizationId}/products/${id}`)
      await expectStatus(response, 200)
      const { product } = await response.json() as { product: Product }
      return { published: product.publications.find(item => item.organization_id === organizationId)!.published, live: product.stay!.live }
    }))
    const screen = await request.get('/api/dashboard/catalog', { params: { org: slug, document: 'true', pagination: 'grid' } })
    await expectStatus(screen, 200)
    const document = catalogScreenDocumentSchema.parse(await screen.json())
    const billing = await request.get(`/api/organizations/${organizationId}/billing/homes?adding=2`)
    await expectStatus(billing, 200)
    const quote = await billing.json() as { plan: string; homes: { used: number; drafts: number }; adding: Record<string, unknown>; billing: { period_end: string; trial_end: string | null } }
    return { listed, badges: document.cards!.map(card => [card.label, card.badge?.label]).sort(), actions: document.toolbar?.filter(item => item.id === 'activate-drafts').map(item => item.label), homes: { used: quote.homes.used, drafts: quote.homes.drafts }, quote }
  }
  const before = await read()
  expect(before).toMatchObject({
    listed: [{ published: false, live: false }, { published: false, live: false }], badges: [['Cliff Cabin', 'Unlisted'], ['Lake House', 'Unlisted']], actions: ['Turn on 2 drafts'],
    homes: { used: 0, drafts: 2 }, quote: { plan: 'growth', adding: { count: 2, additional_homes: 2, amount_minor: 800, allowed: true }, billing: { trial_end: null } },
  })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await page.goto(`/dashboard/${slug}/products`)
  await page.getByRole('button', { name: 'Turn on 2 drafts', exact: true }).click()
  const review = page.getByRole('group', { name: 'Turn on 2 homes?', exact: true })
  const periodEnd = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: TIME_ZONE }).format(new Date(before.quote.billing.period_end))
  await expect(review.getByText(`2 × $4.00 per month, $8.00 in total. Billed on your next invoice for the period ending ${periodEnd}.`, { exact: true })).toBeInViewport()
  await expect(review.getByText('• Cliff Cabin', { exact: true })).toBeVisible()
  await expect(review.getByText('• Lake House', { exact: true })).toBeVisible()
  const confirm = review.getByRole('button', { name: 'Turn on 2 homes', exact: true })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await captureWholePage(page, testInfo.outputPath('menu-parity-turn-on-drafts-review-375.png'))
  // Cancel leaves the drafts as they were.
  await review.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(review).toHaveCount(0)
  expect(await read()).toEqual(before)
  await page.getByRole('button', { name: 'Turn on 2 drafts', exact: true }).click()
  const activated = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/dashboard/stay-homes/activate')
  await confirm.click()
  await expectStatus(await activated, 200)
  await expect(review).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Turn on 2 drafts', exact: true })).toHaveCount(0)
  for (const id of [cabin, lake]) {
    // Catalog draws the status as a dot alone, as Airbnb's listings do; its word is the tile's accessible name.
    const tile = page.getByTestId(`selector-item-${id}`).filter({ visible: true })
    await expect(tile).toHaveAccessibleName(/ Listed$/)
    await expect(tile.getByTestId('status-dot-success')).toBeVisible()
  }
  await captureWholePage(page, testInfo.outputPath('menu-parity-turn-on-drafts-listed-375.png'))
  const after = await read()
  expect({ ...after, quote: undefined }).toEqual({
    listed: [{ published: true, live: true }, { published: true, live: true }], badges: [['Cliff Cabin', 'Listed'], ['Lake House', 'Listed']], actions: [],
    homes: { used: 2, drafts: 0 }, quote: undefined,
  })
})

test('homes that share availability close each other\'s nights in both calendars at 375 px', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(180_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Requires isolated CI D1')
  const { request, headers, slug, organizationId, location, call, productId: a, ownerMemberId } = await createStayHome(page, baseURL!, { internalName: 'Home A' })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`/dashboard/${slug}/products/${a}/unit`)
  await expect(page.getByText('Only homes in the same time zone can share availability. None of your other homes is in this home’s time zone.', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add home', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('calendar-walk40-unit-empty-375.png') })
  const response = await request.post(`/api/editor/organizations/${organizationId}/products`, { headers, data: {
    kind: 'stay', name: 'Home B', active: true, idempotency_key: `${slug}-sibling`, stay: { internal_name: 'Home B', location_id: location.id, assigned_member_id: ownerMemberId, check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 1 },
  } })
  await expectStatus(response, 201)
  const b = (await response.json() as { product: { id: string } }).product.id
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await page.setViewportSize({ width: 375, height: 812 })
  const editor = `/dashboard/${slug}/products/${b}`
  await page.goto(editor)
  // A home that shares availability with none has no card for it, as Airbnb has none: the host adds it from Add detail.
  await expect(page.getByTestId('catalog-unit')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add detail', exact: true }).click()
  await page.getByRole('menuitem', { name: /Shared availability/ }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-unit-row-375.png') })
  await page.getByRole('menuitem', { name: /Shared availability/ }).click()
  await expect(page.getByText('Choose the homes that share availability with this one. A night taken on any of them is closed on the others. Prices, minimum stays and content stay separate for each home.')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('listing-editor-unit-picker-375.png') })
  await page.getByTestId(`catalog-${a}`).click()
  await expect(page).toHaveURL(editor)
  await expect(page.getByTestId('catalog-unit')).toContainText('Home A')
  await expect(page.getByTestId('catalog-unit')).toContainText('A night taken on a home that shares availability with this one is closed here too.')
  // The home it shares with opens from there.
  await page.goto(`${editor}/unit`)
  await expect(page.getByTestId(`catalog-peer-${a}`)).toHaveAttribute('href', `/dashboard/${slug}/products/${a}`)
  const reservation = await call<{ booking_id: string; version: number }>('create_product_booking', { product_id: a, idempotency_key: `${slug}-unit-stay`, check_in_date: localDay(2), check_out_date: localDay(4), adults: 1, guest_name: 'Guest', total_minor: 20000 })
  expect(reservation.error).toBeNull()
  const calendar = await call<{ nights: Array<{ available: boolean; sibling_closure: { booking_id: string; code: string } | null }> }>('get_stay_calendar', { product_id: b, from: localDay(2), to: localDay(4) })
  expect(calendar.error).toBeNull()
  expect(calendar.data!.nights).toEqual(expect.arrayContaining([expect.objectContaining({ available: false, sibling_closure: expect.objectContaining({ booking_id: reservation.data!.booking_id, code: 'booked' }) })]))
  const releasedUnblock = await page.request.put(`/api/dashboard/stay-homes/${b}/nights?org=${encodeURIComponent(slug)}`, { headers: authRequestHeaders(baseURL!), data: { from: localDay(2), to: localDay(4), closed: false } })
  expect(releasedUnblock.status()).toBe(409)
  const refusal = await releasedUnblock.json() as { data: { code: string } }
  expect(refusal.data.code).toBe('STAY_NIGHTS_UNAVAILABLE')
  const afterUnblock = await call<{ nights: unknown[] }>('get_stay_calendar', { product_id: b, from: localDay(2), to: localDay(4) })
  expect(afterUnblock.data!.nights).toEqual(calendar.data!.nights)

  await page.goto(`/dashboard/${slug}/calendar?view=homes&from=${localDay(2)}`)
  const cell = page.getByTestId(`night-${b}-${localDay(2)}`)
  await expect(cell).toHaveAccessibleName(/Booked on Home A/)
  await expect(cell.getByText('Booked on Home A', { exact: true })).toBeVisible()
  await cell.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath(`calendar-unit-375.png`) })
  await cell.click()
  await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
  await expect(page.getByTestId('catalog-availability')).toHaveText(/^Unavailable\s*Booked on Home A$/)
  const source = page.getByTestId(`catalog-stay:${reservation.data!.booking_id}`)
  await expect(source).toHaveAccessibleName('View stay')
  await expect(source).toHaveAttribute('href', new RegExp(reservation.data!.booking_id))
  await page.screenshot({ path: testInfo.outputPath(`calendar-unit-night-pane-375.png`) })
  await source.click()
  await expect(page).toHaveURL(new RegExp(reservation.data!.booking_id))
  const conflictFirst = await call<{ booking_id: string }>('create_product_booking', { product_id: a, idempotency_key: `${slug}-conflict-first`, check_in_date: localDay(6), check_out_date: localDay(8), adults: 1, guest_name: 'First guest', total_minor: 20000 })
  expect(conflictFirst.error).toBeNull()
  const conflictLater = await call<{ booking_id: string }>('create_product_booking', { product_id: b, overbooking: true, idempotency_key: `${slug}-conflict-later`, check_in_date: localDay(6), check_out_date: localDay(8), adults: 1, guest_name: 'Later guest', total_minor: 20000 })
  expect(conflictLater.error).toBeNull()
  await page.goto(`/dashboard/${slug}/calendar?view=homes&from=${localDay(6)}`)
  const marker = page.getByTestId(`stay-${conflictLater.data!.booking_id}`)
  await expect(marker).toHaveAccessibleName(/Overbooked/i)
  await expect(page.getByTestId(`stay-overbooked-${conflictLater.data!.booking_id}`)).toBeVisible()
  await marker.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('calendar-unit-conflict-375.png') })
  await page.goto(`${editor}/unit`)
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page).toHaveURL(editor)
  await expect(page.getByTestId('catalog-unit')).toHaveCount(0)
  const reopened = await call<{ nights: Array<{ available: boolean }> }>('get_stay_calendar', { product_id: b, from: localDay(2), to: localDay(4) })
  expect(reopened.error).toBeNull()
  expect(reopened.data!.nights.every(night => night.available)).toBe(true)
  await page.goto(`/dashboard/${slug}/calendar?view=homes&from=${localDay(2)}`)
  await expect(page.getByTestId(`night-${b}-${localDay(2)}`)).not.toHaveAccessibleName(/Booked on/)
  // Two homes holding reservations on the same nights cannot start sharing availability: the host is told which nights.
  const refusedJoin = await call('update_product', { product_id: b, stay: { unit_with_product_id: a } })
  const shown = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  expect(refusedJoin.error).toContain(`Both homes have reservations on ${shown.format(new Date(`${localDay(6)}T00:00:00Z`))}–${shown.format(new Date(`${localDay(7)}T00:00:00Z`))}. Move or cancel one before sharing availability.`)
  const later = await call<{ record: { version: number } }>('get_product_booking', { booking_id: conflictLater.data!.booking_id })
  expect(later.error).toBeNull()
  const cancelled = await call('cancel_product_booking', { booking_id: conflictLater.data!.booking_id, version: later.data!.record.version, idempotency_key: `${slug}-conflict-later-cancel` })
  expect(cancelled.error).toBeNull()
  const joinedByTool = await call<{ product: { stay: { unit_id: string } } }>('update_product', { product_id: b, stay: { unit_with_product_id: a } })
  expect(joinedByTool.error).toBeNull()
  const targetUnit = await call<{ product: { stay: { unit_id: string } } }>('get_product', { product_id: a })
  expect(targetUnit.error).toBeNull()
  expect(joinedByTool.data!.product.stay.unit_id).toBeTruthy()
  expect(joinedByTool.data!.product.stay.unit_id).toBe(targetUnit.data!.product.stay.unit_id)
  const listed = await call<{ products: Array<{ id: string; unit_id: string | null }> }>('list_products', { kind: 'stay' })
  expect(listed.error).toBeNull()
  expect(listed.data!.products.find(product => product.id === b)!.unit_id).toBe(targetUnit.data!.product.stay.unit_id)
  const removedByTool = await call<{ product: { stay: { unit_id: string | null } } }>('update_product', { product_id: b, stay: { unit_with_product_id: null } })
  expect(removedByTool.error).toBeNull()
  expect(removedByTool.data!.product.stay.unit_id).toBeNull()

})

test('reservation readiness stops after arrival day', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(180_000)
  const { slug, call, productId } = await createStayHome(page, baseURL!)
  const previous = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-past`, check_in_date: localDay(-5), check_out_date: localDay(-3), adults: 1, guest_name: 'Past Guest', total_minor: 10000,
  })
  expect(previous.error).toBeNull()
  const hosting = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-hosting`, check_in_date: localDay(-2), check_out_date: localDay(2), adults: 1, guest_name: 'Current Guest', total_minor: 10000,
  })
  expect(hosting.error).toBeNull()
  const arrival = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-arrival`, check_in_date: localDay(2), check_out_date: localDay(4), arrival_time: '01:00', adults: 1, guest_name: 'Arriving Guest', total_minor: 10000,
  })
  expect(arrival.error).toBeNull()
  const future = await call<{ record: { readiness: { task_id: string } | null } }>('get_product_booking', { booking_id: arrival.data!.booking_id })
  expect(future.error).toBeNull()
  expect(future.data!.record.readiness).not.toBeNull()
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}/bookings/${arrival.data!.booking_id}`)
  await expect(page.getByTestId('catalog-readiness')).toBeVisible()
  for (const booking of [hosting, previous]) {
    const detail = await call<{ record: { readiness: unknown } }>('get_product_booking', { booking_id: booking.data!.booking_id })
    expect(detail.error).toBeNull()
    expect(detail.data!.record.readiness).toBeNull()
    await page.goto(`/dashboard/${slug}/bookings/${booking.data!.booking_id}`)
    await expect(page.getByText('Check-in', { exact: true }).first()).toBeVisible()
    await expect(page.getByTestId('catalog-readiness')).toHaveCount(0)
  }
  await page.screenshot({ path: testInfo.outputPath('reservation-readiness-375.png') })
})


test('arrival-day readiness uses the checkout on the same local day in a +07 home', async ({ page, baseURL }, info) => {
  test.setTimeout(180_000)
  const { slug, call, productId, request, organizationId } = await createStayHome(page, baseURL!)
  const prior = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-departing`, check_in_date: localDay(-2), check_out_date: localDay(0), adults: 1, guest_name: 'Bruno Costa', guest_email: 'bruno.costa@playwright.example', total_minor: 10000,
  })
  expect(prior.error).toBeNull()
  const arrival = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-arriving`, check_in_date: localDay(0), check_out_date: localDay(2), arrival_time: '00:00', adults: 2, guest_name: 'Ana Torres', guest_email: 'ana.torres@playwright.example', total_minor: 10000,
  })
  expect(arrival.error).toBeNull()
  const detail = await call<{ record: { starts_at: string; timezone: string; readiness: { task_id: string } | null } }>('get_product_booking', { booking_id: arrival.data!.booking_id })
  expect(detail.error).toBeNull()
  expect(detail.data!.record.timezone).toBe(TIME_ZONE)
  expect(detail.data!.record.starts_at).toBe(`${localDay(-1)}T17:00:00.000Z`)
  expect(detail.data!.record.readiness).not.toBeNull()
  const task = await request.get(`/api/organizations/${organizationId}/tasks/${detail.data!.record.readiness!.task_id}`)
  await expectStatus(task, 200)
  expect((await task.json()).task.booking_id).toBe(prior.data!.booking_id)
  const session = await request.get('/api/auth/get-session')
  await expectStatus(session, 200)
  const name = (await session.json()).user.name
  await page.setViewportSize({ width: 375, height: 844 })
  await page.setExtraHTTPHeaders({ 'x-blawby-timezone': 'Asia/Ho_Chi_Minh' })
  await page.goto(`/dashboard/${slug}`)
  const checkout = page.getByTestId(`today-item:departure:${prior.data!.booking_id}`)
  await expect(checkout.getByTestId(`when:departure:${prior.data!.booking_id}`)).toHaveText('11:00 AM')
  await expect(checkout.getByTestId(`line:departure:${prior.data!.booking_id}`)).toHaveText(`Cliff Cabin · Clean scheduled with ${name}`)
  await checkout.scrollIntoViewIfNeeded()
  await captureWholePage(page, info.outputPath('today-turnover-375.png'))
  // Both stays are owed in full, so the Today tab carries its dot. Once each reservation records the money it was paid outside Blawby and the home is cleaned, the cards and the dot are gone.
  const dot = page.getByTestId('dashboard-nav-today-work')
  const unpaid = (booking: typeof prior) => page.getByTestId(`today-item:unpaid:${booking.data!.booking_id}`)
  const owed = async () => {
    const today = await request.get('/api/dashboard/today', { params: { org: slug } })
    await expectStatus(today, 200)
    return ((await today.json()) as { cards: Array<{ id: string }> }).cards.map(card => card.id).filter(id => id.startsWith('unpaid:')).sort()
  }
  await expect.poll(owed).toEqual([arrival, prior].map(booking => `unpaid:${booking.data!.booking_id}`).sort())
  await page.reload()
  await expect(unpaid(prior)).toContainText('Set up payments')
  await expect(dot).toBeVisible()
  await captureWholePage(page, info.outputPath('today-dot-375.png'))
  for (const booking of [prior, arrival]) {
    await page.goto(`/dashboard/${slug}/bookings/${booking.data!.booking_id}/payment`)
    const amount = page.locator('#dashboard-panel-booking-payment').getByRole('textbox', { name: 'Amount (THB)', exact: true })
    if (booking === prior) {
      await amount.fill('-100')
      await expect(page.getByTestId('catalog-save')).toBeDisabled()
      await amount.fill('0')
      await expect(page.getByTestId('catalog-save')).toBeDisabled()
    }
    await amount.fill('100')
    if (booking === prior) await captureWholePage(page, info.outputPath('stay-host-parity-record-payment-375.png'))
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${slug}/bookings/${booking.data!.booking_id}`)
  }
  // The clean is today's work until the home's 3 PM check-in, so it is done too.
  await expectStatus(await request.post(`/api/organizations/${organizationId}/tasks/${detail.data!.record.readiness!.task_id}/complete`, { data: {} }), 200)
  await page.goto(`/dashboard/${slug}`)
  await expect(unpaid(prior)).toHaveCount(0)
  await expect(unpaid(arrival)).toHaveCount(0)
  await expect(checkout).toBeVisible()
  await expect(dot).toHaveCount(0)
  await captureWholePage(page, info.outputPath('today-dot-cleared-375.png'))
  // A task due today lights it again, and marking the task done on its own page puts it out there, with no visit to Today.
  const due = await call<{ task: { id: string } }>('create_task', { title: 'Replace the porch light', due_at: `${localDay(0)}T12:00:00.000Z`, idempotency_key: `${slug}-porch` })
  expect(due.error).toBeNull()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/dashboard/${slug}/tasks/${due.data!.task.id}`)
  await expect(dot).toBeVisible()
  await page.locator('#dashboard-panel-organization-task').getByText('Mark as done', { exact: true }).click()
  await page.getByTestId('catalog-save').click()
  await expect(dot).toHaveCount(0)
  await expect(page).toHaveURL(url => url.pathname === `/dashboard/${slug}/tasks/${due.data!.task.id}`)
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}`)
  await page.setExtraHTTPHeaders({ 'x-blawby-timezone': 'Asia/Taipei' })
  await page.reload()
  await expect(checkout.getByTestId(`when:departure:${prior.data!.booking_id}`)).toHaveText('11:00 AM Thailand Time')
  await page.setExtraHTTPHeaders({ 'x-blawby-timezone': 'Asia/Ho_Chi_Minh' })

  await page.goto(`/dashboard/${slug}/bookings/${arrival.data!.booking_id}`)
  await expect(page.getByTestId('catalog-readiness')).toBeVisible()

  // The cleaner's Done asks for towels for the guests arriving that day, not the home's baseline of four. Today's own
  // clean is done, so the job opened here is a later stay whose next guests check in the day it ends.
  const empty = await call<{ checklist: { revision: string } }>('get_home_turnover_checklist', { product_id: productId })
  expect(empty.error).toBeNull()
  const saved = await call('set_home_turnover_checklist', { product_id: productId, expected_revision: empty.data!.checklist.revision,
    items: [{ title: 'Bath towels', type: 'count', minimum: 2, per_guest: true, baseline: 4, photo_required: true }] })
  expect(saved.error).toBeNull()
  const leavingGuest = 'Lena Fischer'
  const leaving = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-leaving`, check_in_date: localDay(2), check_out_date: localDay(3), adults: 1, guest_name: leavingGuest, total_minor: 10000,
  })
  expect(leaving.error).toBeNull()
  const sameDay = await call<{ booking_id: string }>('create_product_booking', {
    product_id: productId, idempotency_key: `${slug}-same-day`, check_in_date: localDay(3), check_out_date: localDay(4), adults: 2, children: 1, guest_name: 'Omar Haddad', total_minor: 10000,
  })
  expect(sameDay.error).toBeNull()
  const clean = await call<{ record: { readiness: { task_id: string } | null } }>('get_product_booking', { booking_id: sameDay.data!.booking_id })
  expect(clean.error).toBeNull()
  const jobId = clean.data!.record.readiness!.task_id
  const required = await call<{ checklist: { arrival: unknown; items: { required: number }[] } }>('get_turnover_requirements', { task_id: jobId })
  expect(required.error).toBeNull()
  expect(required.data!.checklist).toMatchObject({ arrival: { guests: 3, check_in_date: localDay(3) }, items: [{ required: 6 }] })
  // The host's own clean opens from Upcoming into the job's team conversation, where its Done is.
  const jobCard = async () => {
    const upcoming = await request.get('/api/dashboard/today', { params: { org: slug, range: 'upcoming' } })
    await expectStatus(upcoming, 200)
    const cards = ((await upcoming.json()) as { cards: Array<{ id: string; to: string | null }> }).cards
    return cards.find(card => card.id === `task:${jobId}`) ?? cards.map(card => card.id)
  }
  await expect.poll(jobCard).toMatchObject({ id: `task:${jobId}`, to: expect.stringMatching(new RegExp(`^/dashboard/${slug}/messages/`)) })
  const tasksPath = `/dashboard/${slug}/tasks`
  const upcomingPath = `/dashboard/${slug}?range=upcoming`
  await page.goto(upcomingPath)
  const tasksEntry = page.getByTestId('today-tasks')
  await expect(tasksEntry).toHaveAttribute('href', `${tasksPath}?range=upcoming`)
  await tasksEntry.click()
  await expect(page).toHaveURL(url => url.pathname + url.search === `${tasksPath}?range=upcoming`)
  const result = page.getByTestId(`today-item:task:${jobId}`)
  await expect(result).toContainText('Open the job')
  const body = page.getByTestId('tasks-body')
  const header = page.getByTestId('tasks-header')
  const strip = body.getByTestId('task-kinds')
  const upcoming = strip.getByTestId('task-filter-upcoming')
  const cleans = strip.getByTestId('task-kind-turnover')
  const other = strip.getByTestId('task-kind-other')
  const results = body.getByTestId(/^today-item:task:/)
  const chips = strip.getByTestId(/^task-(filter|kind)-/)
  await expect(chips).toHaveCount(11)
  expect(await chips.evaluateAll(elements => new Set(elements.map(element => element.getBoundingClientRect().y)).size)).toBe(1)
  await expect(strip.getByTestId('task-filter-today')).toBeInViewport({ ratio: 1 })
  await expect(upcoming).toBeInViewport({ ratio: 1 })
  await expect(other).not.toBeInViewport()
  await page.screenshot({ path: info.outputPath('today-tasks-upcoming-375.png') })
  await upcoming.hover()
  await page.mouse.wheel(2_000, 0)
  await expect(other).toBeInViewport({ ratio: 1 })
  await expect(upcoming).not.toBeInViewport()
  await page.screenshot({ path: info.outputPath('today-tasks-scrolled-375.png') })
  await other.click()
  await expect(page).toHaveURL(url => url.pathname === tasksPath && url.searchParams.get('range') === 'upcoming'
    && url.searchParams.get('kind') === 'custom,booking_review')
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(other).toHaveAttribute('aria-selected', 'true')
  await expect(other).toBeInViewport({ ratio: 1 })
  await expect(result).toHaveCount(0)
  await other.click()
  await expect(page).toHaveURL(url => url.pathname + url.search === `${tasksPath}?range=upcoming`)
  await expect(other).toHaveAttribute('aria-selected', 'false')
  await cleans.click()
  const upcomingCleansPath = `${tasksPath}?range=upcoming&kind=turnover`
  await expect(page).toHaveURL(url => url.pathname + url.search === upcomingCleansPath)
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(cleans).toHaveAttribute('aria-selected', 'true')
  await expect(results.nth(1)).toBeVisible()

  const firstName = leavingGuest.split(' ')[0]!
  const query = firstName.toUpperCase()
  const title = platformText('en', 'cms_metadata.today.clean_up_after_group', { group: firstName })
  const search = body.getByTestId('tasks-search')
  const openSearch = header.getByRole('button', { name: platformText('en', 'cms.search_tasks'), exact: true })
  const closeSearch = header.getByRole('button', { name: platformText('en', 'cms.close_search'), exact: true })
  await expect(search).toHaveCount(0)
  await openSearch.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('today-tasks-closed-search-375.png') })
  const beforeSearchY = (await result.boundingBox())!.y
  const beforeStripY = (await strip.boundingBox())!.y
  await openSearch.click()
  await expect(search).toBeVisible()
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await expect(strip).toBeInViewport({ ratio: 1 })
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(cleans).toHaveAttribute('aria-selected', 'true')
  const fieldBox = (await search.boundingBox())!
  const openStripY = (await strip.boundingBox())!.y
  expect(fieldBox.y + fieldBox.height).toBeLessThanOrEqual(openStripY)
  expect(openStripY).toBeGreaterThan(beforeStripY)
  expect((await result.boundingBox())!.y).toBe(beforeSearchY + openStripY - beforeStripY)
  await page.screenshot({ path: info.outputPath('today-tasks-empty-search-375.png') })
  await search.fill(query)
  const searchParams = new URLSearchParams({ q: query, search: '1' })
  const taskSearch = `range=upcoming&kind=turnover&${searchParams}`
  const filteredTasks = (url: URL) => url.pathname + url.search === `${tasksPath}?${taskSearch}`
  await expect(page).toHaveURL(filteredTasks)
  await expect(results).toHaveCount(1)
  await expect(result.getByTestId(`title:task:${jobId}`)).toHaveText(title)
  await page.screenshot({ path: info.outputPath('today-tasks-search-375.png') })

  // Nobody accepts their own home's clean: its page has Mark as done.
  await result.click()
  await expect(page).toHaveURL(url => url.pathname + url.search === `${tasksPath}/${jobId}?${taskSearch}`)
  const own = page.locator('#dashboard-panel-organization-task')
  await expect(own.getByText('Mark as done', { exact: true })).toBeVisible()
  await expect(own).not.toContainText(/Accept|Can’t do it|Not confirmed yet/)
  await captureWholePage(page, info.outputPath('today-task-own-clean-375.png'))
  await own.getByTestId('dashboard-navbar-back').filter({ visible: true }).click()
  await expect(page).toHaveURL(filteredTasks)
  await expect(search).toHaveValue(query)
  await expect(strip).toBeInViewport({ ratio: 1 })
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(cleans).toHaveAttribute('aria-selected', 'true')
  await expect(results).toHaveCount(1)
  await expect(result).toBeVisible()
  await search.press('Escape')
  await expect(page).toHaveURL(url => url.pathname + url.search === upcomingCleansPath)
  await expect(search).toHaveCount(0)
  await expect(openSearch).toBeFocused()
  await expect.poll(async () => (await result.boundingBox())!.y).toBe(beforeSearchY)
  await expect(strip).toBeVisible()
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(cleans).toHaveAttribute('aria-selected', 'true')
  await expect(results.nth(1)).toBeVisible()

  await openSearch.click()
  await search.fill(query)
  await expect(page).toHaveURL(filteredTasks)
  await closeSearch.click()
  await expect(page).toHaveURL(url => url.pathname + url.search === upcomingCleansPath)
  await expect(search).toHaveCount(0)
  await expect(strip).toBeVisible()
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(cleans).toHaveAttribute('aria-selected', 'true')
  await expect(results.nth(1)).toBeVisible()

  const tasksBack = page.locator('#dashboard-panel-organization-tasks').getByTestId('dashboard-navbar-back').filter({ visible: true })
  await expect(tasksBack).toHaveAttribute('href', upcomingPath)
  await tasksBack.click()
  await expect(page).toHaveURL(url => url.pathname + url.search === upcomingPath)
  await expect(page.getByTestId('today-range-upcoming')).toHaveAttribute('aria-selected', 'true')

  const cleanCountPath = `${upcomingPath}&category=clean`
  await page.locator(`a[href="${cleanCountPath}"]`).click()
  await expect(page).toHaveURL(url => url.pathname + url.search === cleanCountPath)
  await openSearch.click()
  await search.fill(query)
  const searchedCountPath = `${cleanCountPath}&${searchParams}`
  await expect(page).toHaveURL(url => url.pathname + url.search === searchedCountPath)
  await expect(header.getByRole('link', { name: 'View all', exact: true })).toHaveAttribute('href', `${tasksPath}?${taskSearch}`)
  await expect(results).toHaveCount(1)

  const { to: conversationPath } = (await jobCard()) as { to: string }
  await result.click()
  await expect(page).toHaveURL(url => url.pathname === conversationPath)
  const conversationId = conversationPath.split('/').at(-1)
  const thread = await request.get(`/api/messages/${conversationId}/screen`, { params: { org: slug } })
  await expectStatus(thread, 200)
  const { page: jobPage } = (await thread.json() as CatalogScreenDocument).thread!
  expect(jobPage.conversation.kind).toBe('team')
  expect(Object.values(jobPage.job_actions!)).toContain(jobId)
  const conversation = page.locator('#dashboard-panel-organization-messages-thread')
  await expect(conversation.getByTestId('conversation-job-done')).toBeVisible()
  await page.screenshot({ path: info.outputPath('today-linked-job-375.png') })
  await conversation.getByRole('link', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname + url.search === searchedCountPath)
  await expect(search).toHaveValue(query)
  await expect(upcoming).toHaveAttribute('aria-selected', 'true')
  await expect(cleans).toHaveAttribute('aria-selected', 'true')
  await expect(results).toHaveCount(1)
  await expect(result).toBeVisible()
  await page.screenshot({ path: info.outputPath('today-clean-search-return-375.png') })

  await page.goto(conversationPath)
  await expect(page).toHaveURL(url => url.pathname + url.search === conversationPath)
  await expect(page.getByTestId('conversation-job-done')).toBeVisible()
  await captureWholePage(page, info.outputPath('today-job-conversation-375.png'))
  await page.getByTestId('conversation-job-done').click()
  const sheet = page.getByTestId('turnover-checklist-sheet')
  await expect(sheet.getByText('/ 6', { exact: true })).toBeVisible()
  await expect(sheet.getByTestId('turnover-checklist-arrival')).toHaveText(/^3 guests arriving /)
  await page.screenshot({ path: info.outputPath('turnover-checklist-same-day-375.png') })
  const selectPhoto = async (button: string, name: string, buffer: Buffer) => {
    const chooser = page.waitForEvent('filechooser')
    await sheet.getByRole('button', { name: button, exact: true }).click()
    await (await chooser).setFiles({ name, mimeType: 'image/jpeg', buffer })
  }
  await sheet.getByRole('textbox', { name: 'Bath towels' }).fill('6')
  await selectPhoto('Add photo', 'unreadable.jpg', Buffer.from('Not a JPEG'))
  await expect(sheet.getByRole('alert')).toHaveText('unreadable.jpg: The photo could not be read')
  const advance = sheet.getByTestId('turnover-checklist-continue')
  const photo = await sharp({ create: { width: 2700, height: 1800, channels: 3, background: '#dbeafe' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer()
  await selectPhoto('Add photo', 'checklist.jpg', photo)
  await expect(sheet.getByText('Photo attached', { exact: true })).toBeVisible()
  await advance.click()
  const complete = `/api/organizations/${organizationId}/tasks/${jobId}/complete`
  const sendPhoto = Promise.withResolvers<undefined>()
  await page.route(url => url.pathname === complete, async route => {
    await sendPhoto.promise
    await route.continue()
  }, { times: 1 })
  const submitted = page.waitForResponse(response => new URL(response.url()).pathname === complete && response.request().method() === 'POST')
  try {
    await advance.click()
    await expect(advance).toBeDisabled()
    await expect(advance).toHaveAttribute('aria-busy', 'true')
    await expect(advance.getByRole('progressbar')).toBeVisible()
    await page.screenshot({ path: info.outputPath('turnover-checklist-submitting-375.png') })
  } finally {
    sendPhoto.resolve(undefined)
  }
  expect((await submitted).status()).toBe(200)
  await expect(sheet).toBeHidden()
  await page.getByTestId('turnover-checklist-view').click()
  const receipt = page.getByTestId('turnover-checklist-detail')
  const receiptPhoto = receipt.locator('img[src*="/api/media/"]')
  await expect.poll(() => receiptPhoto.evaluate(image => {
    const photo = image as HTMLImageElement
    return [photo.naturalWidth, photo.naturalHeight]
  })).toEqual([1067, 1600])
  // The photo was taken at the home's time, as its Done says, whatever zone the reader's browser is in.
  const submissions = await call<{ submissions: Array<{ task_id: string; submitted_at: string }> }>('list_turnover_submissions', { from: localDay(0), to: localDay(0) })
  expect(submissions.error).toBeNull()
  const submittedAt = submissions.data!.submissions.find(submission => submission.task_id === jobId)!.submitted_at
  await expect(receipt.getByText(/^Taken /)).toHaveText(`Taken ${new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit' }).format(new Date(submittedAt))}`)
  await page.screenshot({ path: info.outputPath('turnover-checklist-photo-submitted-375.png') })
})

test('a host changes a cleaner assignment from the member and reads it from the home', async ({ page, baseURL, playwright }, info) => {
  test.setTimeout(120_000)
  const { request, headers, slug, organizationId, productId, call, ownerMemberId, ownerName } = await createStayHome(page, baseURL!)
  const invitee = findE2eAuthFixture('user-e2e-lodging-invitee')!
  const invitation = await request.post('/api/auth/organization/invite-member', { headers, data: { organizationId, email: invitee.email, role: 'cleaner' } })
  await expectStatus(invitation, 200)
  const invited = await invitation.json() as { id: string }
  const guest = await playwright.request.newContext({ baseURL })
  let memberId: string
  try {
    await loginAs(guest, baseURL!, invitee.id)
    memberId = (await acceptOrganizationInvitation(guest, baseURL!, invited.id)).id
    const denied = await guest.put(`/api/messages/listings/${productId}/participants?organization_id=${organizationId}`, { headers, data: { member_id: memberId, access: 'tasks' } })
    await expectStatus(denied, 403)

  } finally { await guest.dispose() }
  const foreign = seededTenant('lodging')
  const foreignHome = foreign.products['cabin-01']!
  const forbiddenHome = await request.put(`/api/messages/listings/${foreignHome.id}/participants?organization_id=${organizationId}`, { headers, data: { member_id: memberId, access: 'tasks' } })
  const missingHome = await request.put(`/api/messages/listings/not-a-home/participants?organization_id=${organizationId}`, { headers, data: { member_id: memberId, access: 'tasks' } })
  await expectStatus(forbiddenHome, 404)
  await expectStatus(missingHome, 404)
  expect(await forbiddenHome.json()).toEqual(await missingHome.json())
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(`/dashboard/${slug}/team/${memberId}/profile`)
  await expect(page.getByTestId('profile-stat-card')).toBeVisible()
  await expect(page.getByTestId('profile-stat-card').locator('[data-testid^="profile-figure-"]')).toHaveCount(0)
  // Another member's empty profile is theirs to introduce; the host's own asks them to.
  await expect(page.getByRole('link', { name: 'Introduce yourself', exact: true })).toHaveCount(0)
  await page.goto(`/dashboard/${slug}/team/${ownerMemberId}/profile`)
  await expect(page.getByRole('link', { name: 'Introduce yourself', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('account-setup-empty-profile-375.png'), fullPage: true })
  await page.getByRole('link', { name: 'Introduce yourself', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/team/${ownerMemberId}/profile/edit$`))
  const readOwnerProfile = () => call('get_member_public_profile', { member_id: ownerMemberId })
  expect(await readOwnerProfile()).toEqual({ data: { profile: null }, error: null })
  const profileEditor = page.getByRole('dialog')
  await expect(profileEditor.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(ownerName)
  const publish = profileEditor.getByRole('switch', { name: 'Publish profile', exact: true })
  await expect(publish).not.toBeChecked()
  await publish.click()
  await page.screenshot({ animations: 'disabled', path: info.outputPath('account-setup-publish-profile-375.png') })
  const schedulePath = `/api/organizations/${organizationId}/members/${ownerMemberId}/scheduling`
  const published = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === schedulePath)
  await profileEditor.getByTestId('catalog-save').click()
  await expectStatus(await published, 200)
  expect(await readOwnerProfile()).toMatchObject({ data: { profile: { member_id: ownerMemberId, public_name: ownerName, public_approved: 1 } }, error: null })

  const memberPath = `/dashboard/${slug}/team/${memberId}`
  const homePath = `/dashboard/${slug}/products/${productId}/team`
  await page.goto(memberPath)
  await expect(page.getByTestId(`catalog-home-${productId}`)).toHaveCount(0)
  await page.getByRole('link', { name: 'Assign to a home', exact: true }).click()
  await page.getByTestId(`catalog-home-${productId}`).click()
  await expect(page).toHaveURL(new URL(homePath, baseURL).href)
  await page.getByTestId(`catalog-access-${memberId}`).click()
  await page.getByRole('radio', { name: 'Tasks', exact: true }).click()
  await page.getByTestId('catalog-save').click()
  await page.goto(memberPath)
  await page.reload()
  await expect(page.getByTestId(`catalog-home-${productId}`)).toContainText('Cleaner')
  await page.screenshot({ path: info.outputPath('account-setup-member-assignment-375.png'), fullPage: true })
  await page.goto(homePath)
  await expect(page.getByTestId(`catalog-access-${memberId}`)).toContainText('Tasks')
  await page.screenshot({ path: info.outputPath('account-setup-home-assignment-375.png'), fullPage: true })
  // Inviting someone to the home is one compact row: icon, title and chevron.
  const invite = page.getByTestId('dashboard-menu-invite')
  await expect(invite).toHaveText('Invite a team member')
  expect((await invite.boundingBox())!.height).toBeLessThanOrEqual(72)
  await invite.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('account-setup-row-06-invite-row-375.png') })
  await page.getByRole('link', { name: 'Invite a team member', exact: true }).click()
  await expect(page).toHaveURL(new URL(`/dashboard/${slug}/team/invite?listing_id=${productId}`, baseURL).href)
  const homeInvitation = await request.get(`/api/dashboard/members/invitations?org=${slug}&listing_id=${productId}`)
  await expectStatus(homeInvitation, 200)
  const form = await homeInvitation.json() as { fields: Array<{ key: string; label: string; value: string }> }
  const selectedHome = form.fields.find(field => field.key === `listing_access.${productId}`)!
  expect(selectedHome.value).toBe('tasks')
  const inviteEditor = page.getByRole('dialog')
  await inviteEditor.getByText('Cleaner', { exact: true }).click()
  const homeChoice = inviteEditor.getByRole('combobox', { name: selectedHome.label, exact: true })
  await expect(homeChoice).toContainText('Tasks')
  await homeChoice.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('account-setup-home-invite-375.png'), fullPage: true })
  await inviteEditor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(inviteEditor).toHaveCount(0)
  await page.goto(homePath)
  await page.getByTestId(`catalog-access-${memberId}`).click()
  await page.getByRole('radio', { name: 'No additional access', exact: true }).click()
  await page.getByTestId('catalog-save').click()
  await page.goto(memberPath)
  await expect(page.getByTestId(`catalog-home-${productId}`)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Assign to a home', exact: true })).toBeVisible()
  await page.goto(`/dashboard/${slug}/team`)
  const email = page.getByTestId(`catalog-${memberId}`).getByText(invitee.email, { exact: true })
  await expect(email).toBeVisible()
  // At phone width the email is read whole, wrapping where it is longer than the row, and the role is drawn once, on its own line under it.
  expect(await email.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const role = page.getByTestId(`catalog-${memberId}`).getByText('Cleaner', { exact: true })
  await expect(role).toHaveCount(1)
  expect((await role.boundingBox())!.y).toBeGreaterThanOrEqual((await email.boundingBox())!.y + (await email.boundingBox())!.height)
  await captureWholePage(page, info.outputPath('account-setup-team-list-375.png'))
})

// Requests and pricing checks from contract/1.9.6-74's ListingCatalog and OfferingEditor loaders.
test('released native listing loaders retain their home and scoped offering contracts', async ({ request, baseURL }) => {
  test.setTimeout(120_000)
  await loginAs(request, baseURL!, E2E_ADMIN_ID)
  for (const key of ['lodging', 'restaurant', 'legal'] as const) {
    const tenant = seededTenant(key)
    for (const product of Object.values(tenant.products).filter(product => ['stay', 'dish', 'service'].includes(product.kind))) {
      if (product.kind === 'stay') {
        const response = await request.get(`/api/dashboard/stay-homes/${product.id}`, { params: { org: tenant.slug, view: 'editor' } })
        await expectStatus(response, 200)
        expect((await response.json()).home.product_id).toBe(product.id)
      } else {
        const path = `/api/editor/organizations/${tenant.organizationId}/products/${product.id}`
        const response = await request.get(path, { params: { org: tenant.slug, editor: '1' } })
        await expectStatus(response, 200)
        const initial = await response.json()
        for (const location_id of [null, ...initial.product.locations.map((location: { location_id: string }) => location.location_id)] as Array<string | null>) {
          const scoped = await request.get(path, { params: { org: tenant.slug, editor: '1', ...(location_id ? { location_id } : {}) } })
          await expectStatus(scoped, 200)
          const read = await scoped.json()
          expect(read.product.id).toBe(product.id)
          expect(read.pricing.location_id).toBe(location_id)
          expect(read.pricing.currency).toBe(tenant.currency)
          expect(read.pricing.variants.map((variant: { product_variant_id: string }) => variant.product_variant_id).sort())
            .toEqual(read.product.variants.map((variant: { id: string }) => variant.id).sort())
        }
      }
    }
  }
})

for (const vertical of ['restaurant', 'service'] as const) test(`listing parity saves dish or consultation leaves in ${vertical}`, async ({ page, baseURL }, info) => {
  test.setTimeout(180_000)
  const request = page.request
  await loginAs(request, baseURL!, E2E_ADMIN_ID)
  const headers = authRequestHeaders(baseURL!)
  const slug = `e2e-leaves-${crypto.randomUUID().slice(0, 8)}`
  const org = await request.post('/api/auth/organization/create', { headers, data: { name: 'Listing verification', slug, default_currency: 'USD', timezone: 'UTC' } })
  await expectStatus(org, 200)
  const organizationId = (await org.json()).id
  const provision = await request.post('/api/organizations', { headers, data: { organization_id: organizationId, name: 'Listing verification', subdomain: slug, vertical, source_locale: 'en' } })
  await expectStatus(provision, 200)
  const call = <T>(name: string, args: Record<string, unknown>) => tool<T>(request, baseURL!, organizationId, name, args)
  const places = await call<{ locations: Array<{ id: string }> }>('list_locations', {})
  expect(places.error).toBeNull()
  const location = places.data!.locations[0]!
  const endpoint = `/api/editor/organizations/${organizationId}/products`
  const created = await request.post(endpoint, { headers, data: { kind: vertical === 'restaurant' ? 'dish' : 'service', name: vertical === 'restaurant' ? 'Seasonal soup' : 'Initial legal consultation',
    idempotency_key: slug, placement: { location_id: location.id }, variants: [{ name: 'Standard', prices: [{ unit_amount: 2000, currency: 'USD', location_id: location.id }] }] } })
  await expectStatus(created, 201)
  const product = (await created.json()).product
  expect(product.locations).toContainEqual(expect.objectContaining({ location_id: location.id }))
  if (vertical === 'service') {
    const members = await request.get('/api/auth/organization/list-members', { params: { organizationId } })
    await expectStatus(members, 200)
    const attorney = (await members.json()).members.find((member: { role: string }) => member.role === 'owner')
    const schedulePath = `/api/organizations/${organizationId}/members/${attorney.id}/scheduling`
    const currentSchedule = await request.get(schedulePath)
    await expectStatus(currentSchedule, 200)
    const scheduling = (await currentSchedule.json()).scheduling
    const hours = await request.put(schedulePath, { headers, data: { timezone: 'UTC', weekly: [{ weekday: 1, start: '09:00', end: '17:00' }], time_off: [], updated_at: scheduling?.updated_at ?? null } })
    await expectStatus(hours, 200)
    const consultation = await request.put(`${endpoint}/${product.id}/booking`, { headers, data: { duration_minutes: 30, default_capacity: 1, confirmation_mode: 'review', online_payment_required: false, scheduling_mode: 'provider', assigned_member_id: attorney.id, held_online: false } })
    await expectStatus(consultation, 200)
  }
  const base = `/dashboard/${slug}/products/${product.id}`
  await page.setViewportSize({ width: 375, height: 844 })
  for (const [leaf, value, key] of [ ['description', 'Clear details for your visit.', 'description'], ['attributes/tagline', 'Plan your visit.', 'tagline'] ] as const) {
    await page.goto(`${base}/${leaf}`)
    await expect(page.getByRole('textbox')).toHaveCount(1)
    await page.getByRole('textbox').fill(value)
    await commitListingLeaf(page)
    const read = await call<{ product: Product }>('get_product', { product_id: product.id })
    expect(read.error).toBeNull()
    expect(key === 'description' ? read.data!.product.description : read.data!.product.details.tagline).toBe(value)
    await page.goto(`${base}/${leaf}`)
    await page.reload()
    await expect(page.getByRole('textbox')).toHaveValue(value)
    await page.screenshot({ path: info.outputPath(`listing-editor-row-08-${vertical}-${key}-375.png`) })
  }
  await page.goto(`${base}/attributes/featured`)
  await page.getByRole('radio', { name: 'Featured', exact: true }).click()
  await commitListingLeaf(page)
  const feature = await call<{ product: Product }>('get_product', { product_id: product.id })
  expect(feature.error).toBeNull()
  expect(feature.data!.product.details.featured).toBe(true)
  await page.goto(`${base}/attributes/featured`)
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Featured', exact: true })).toBeChecked()
  await page.screenshot({ path: info.outputPath(`listing-editor-row-09-${vertical}-featured-375.png`) })
  const imageBytes = await readFile(`tests/e2e/seed/media/${vertical === 'restaurant' ? 'dish' : 'office'}.avif`)
  await page.goto(`${base}/photo`)
  const uploadFinished = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/media/upload'))
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Add photo', exact: true }).click()
  await (await chooser).setFiles({ name: 'listing-photo.avif', mimeType: 'image/avif', buffer: imageBytes })
  const uploadedImage = await uploadFinished
  await expectStatus(uploadedImage, 200)
  const uploadedAsset = await uploadedImage.json()
  await expect(page.locator('#dashboard-panel-product-photo img').first()).toBeVisible()
  await commitListingLeaf(page)
  const media = await call<{ product: Product }>('get_product', { product_id: product.id })
  expect(media.error).toBeNull()
  expect(media.data!.product.image?.asset_id).toBe(uploadedAsset.asset_id)
  await page.goto(`${base}/photo`)
  await page.reload()
  const picture = page.locator('#dashboard-panel-product-photo img').first()
  await expect(picture).toBeVisible()
  expect((await picture.boundingBox())!.width).toBeGreaterThan(280)
  await page.screenshot({ path: info.outputPath(`listing-editor-row-04-${vertical}-media-375.png`) })
  // Its one price opens as the amount itself, at the one location that offers it.
  await page.goto(`${base}/price`)
  const price = page.url()
  await page.getByRole('textbox', { name: 'Amount (USD)', exact: true }).fill('35')
  await commitListingLeaf(page)
  // Saving returns to the editor the price opened from.
  await expect(page).toHaveURL(url => url.pathname === base)
  const priced = await call<{ product: Product }>('get_product', { product_id: product.id })
  expect(priced.error).toBeNull()
  expect(priced.data!.product.variants[0]!.prices).toContainEqual(expect.objectContaining({ unit_amount: 3500, location_id: location.id }))
  await page.goto(price)
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Amount (USD)', exact: true })).toHaveValue('35.00')
  await page.screenshot({ path: info.outputPath(`listing-editor-row-10-${vertical}-price-375.png`) })
})

test('a villa location-sharing preview shows the general area without its pin at 375 px', async ({ page, baseURL }, info) => {
  const { request, headers, slug, productId, call } = await createStayHome(page, baseURL!, { internalName: 'Villa' })
  const typed = await call('update_product', { product_id: productId, stay: { property_type_group: 'houses', property_type: 'villa' } })
  expect(typed.error).toBeNull()
  // The villa pin from the repository's canonical lodging demo provisioning.
  const saved = await request.patch(`/api/dashboard/stay-homes/${productId}?org=${slug}`, { headers, data: { latitude: 8.0326, longitude: 98.8225 } })
  await expectStatus(saved, 200)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`/dashboard/${slug}/products/${productId}/location/sharing`)
  // The general location is the public listing's approximate area: a circle, and no pin anywhere on the map. The sheet opens over the Location
  // page, whose card draws the same area; while the sheet is open that page is inert, so the sheet's map is the only one a reader reaches.
  const sheet = page.getByRole('dialog', { name: 'Location sharing' })
  await expect(sheet.getByRole('radio', { name: /^Show general location/ })).toBeChecked()
  await expect(sheet.getByTestId('map-area')).toBeVisible()
  await expect(page.getByTestId('map-area')).toHaveCount(2)
  await expect(page.locator('[inert]').getByTestId('map-area')).toHaveCount(1)
  await expect(page.getByTestId('map-pin')).toHaveCount(0)
  await expect(sheet.getByTestId('stay-setup-map')).toHaveAttribute('data-map-drawn', 'true', { timeout: 30_000 })
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('listing-location-sharing-general-375.png') })
  await sheet.getByText('Show specific location', { exact: true }).click()
  await expect(sheet.getByTestId('map-pin')).toBeVisible()
  await expect(sheet.getByTestId('map-area')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('listing-location-sharing-specific-375.png') })
})
