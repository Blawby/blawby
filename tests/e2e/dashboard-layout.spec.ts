import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test'
import { pick } from 'zod/mini'
import { captureWholePage, dismissPreviewToolbar, embeddedDashboardDocument, openTenantPage, saveDashboardFixesEvidence, waitForNuxtHydration } from './helpers'
import { authRequestHeaders, loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import type { Product, CatalogProduct } from '../../server/types/products'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../shared/catalog-screen'
import { accountAvailabilityPath, ACCOUNT_SETTINGS_DESTINATION } from '../../shared/account-screen'
import { countCatalog, type CatalogCounts } from '../../utils/product-presentation'
import { daysSinceSeed, seed, seededTenant } from './seed/manifest'
import { devLoginHeaders, localSql, readLocalTenant, seededSiteHeaders, seededSiteURL } from './test-env'
import { addLocalDays, calendarDayOffset, lastYearBoundary, VIEWER_TIMEZONE_COOKIE } from '../../shared/calendar-date'
import { homeCalendarScopeSchema, homeCalendarWindowSchema, placesCalendarWindowSchema } from '../../shared/home-calendar-viewport'
import { ALL_HOMES_FIRST_WINDOW_DAYS, ALL_HOMES_PAGE_SIZE, ALL_HOMES_VISIBLE_DESKTOP_DAYS, ALL_HOMES_VISIBLE_PHONE_DAYS } from '../../shared/business-calendar'
import { formatCalendarDate, formatCalendarRange, localDateAt, localDateTimeToInstant, localPartsAt } from '../../utils/timezone'
import { BROWSER_ERROR_PATH, errorChainForTelemetry, type ExpoErrorReport } from '../../shared/error-telemetry'
import { taskCollectionPath } from '../../shared/task-form'
import { agreementScreenEndpoint } from '../../shared/catalog-routes'
import { agreementScreenSchema } from '../../shared/booking-agreement-screen'
import { bookingEditorPath } from '../../shared/messages-contract'
import { formatMinorAmount, minorAmountToMajor } from '../../shared/prices'
import { todayScreenResponseSchema } from '../../shared/today-screen'
import { insightsPageSchema } from '../../shared/insights-contract'
import { E2E_ADMIN_ID, E2E_PASSWORD, findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { DASHBOARD_PAYLOAD_ELEMENT } from '../../shared/dashboard-first-paint'
import { resolveDashboardLevels, resolveDashboardRoute } from '../../shared/dashboard-route'
const WIDE = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }
const EVIDENCE_PHONE = { ...PHONE, width: 375 }
const homeCalendarSelectionSchema = pick(homeCalendarWindowSchema, { homes: true })

/** A quick reply's editor on the step it is named for. */
const quickReply = (page: Page, step: string) => page.locator('#dashboard-panel-quick-reply').filter({ has: page.getByRole('heading', { name: step, exact: true }) })

/** The panes on screen, left to right, by the id of the level each one draws. */
async function visiblePanes(page: Page): Promise<string[]> {
  return page.locator('[id^="dashboard-panel-"]').evaluateAll(elements => elements
    .filter(element => element.getBoundingClientRect().width > 0)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map(element => element.id.replace('dashboard-panel-', '')))
}

async function expectPanes(page: Page, panes: string[]) {
  await expect.poll(() => visiblePanes(page)).toEqual(panes)
}

async function open(page: Page, path: string) {
  const response = await page.goto(path)
  expect(response?.status()).toBe(200)
}

async function expectDashboardFont(target: Locator, weight?: string) {
  await expect(target).toHaveCSS('font-family', 'Poppins')
  if (weight !== undefined) await expect(target).toHaveCSS('font-weight', weight)
  expect(await target.evaluate(async node => {
    const { fontWeight, fontSize, fontFamily } = getComputedStyle(node)
    const faces = await document.fonts.load(`${fontWeight} ${fontSize} ${fontFamily}`, node.textContent ?? '')
    return faces.length > 0 && faces.every(face => face.status === 'loaded')
  })).toBe(true)
}

test('listing pricing separates discount types and opens help from the price document', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-64']!
  const price = `/dashboard/${tenant.slug}/products/${home.id}/price`
  const homeApi = `/api/dashboard/stay-homes/${home.id}?org=${tenant.slug}`
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  let calendarRules: { calendar_rules: unknown } | undefined
  try {
    const before = await page.request.get(homeApi)
    expect(before.status()).toBe(200)
    const { home: { calendar_rules } } = await before.json()
    calendarRules = { calendar_rules }
    const saved = await page.request.patch(homeApi, { data: { calendar_rules: { ...calendar_rules, pricing_rules: [
      { rule_type: 'BOOKED_BEYOND_AT_LEAST_X_DAYS', threshold_one: 90, price_change: 10 },
      { rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', threshold_one: 3, price_change: 15 },
      { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 5, price_change: 12 },
      { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 20 },
      { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 28, price_change: 25 },
      { rule_type: 'BOOKED_BEYOND_AT_LEAST_X_DAYS', threshold_one: 120, price_change: 15 },
    ] } } })
    expect(saved.status()).toBe(200)
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: width === 375 ? 1100 : 1120 })
      const picture = (name: string) => page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`listing-editor-pricing-${name}-${width}.png`) })
      await open(page, price)
      await expect(page.getByRole('heading', { name: 'More discounts', exact: true })).toBeVisible()
      await expect(page.getByTestId('catalog-weekly')).toContainText('20%')
      await expect(page.getByTestId('catalog-early-bird')).toContainText('10% · 3 months before arrival')
      await expect(page.getByTestId('catalog-early-bird')).toContainText('+ 1 more')
      await expect(page.getByTestId('catalog-trip-length')).toContainText('12% · 5 nights or more')
      await picture('index')
      for (const [section, title] of [['weekly', 'Weekly discount'], ['monthly', 'Monthly discount']] as const) {
        await page.getByTestId(`catalog-${section}`).click()
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
        await picture(section)
        await open(page, price)
      }
      for (const [section, title, rule, label] of [
        ['early-bird', 'Early bird discounts', 0, 'Months before arrival'],
        ['last-minute', 'Last-minute discounts', 1, 'Days before arrival'],
        ['trip-length', 'Trip length discounts', 2, 'Minimum nights'],
      ] as const) {
        await page.getByTestId(`catalog-${section}`).click()
        await expect(page).toHaveURL(new RegExp(`/price/${section}$`))
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
        await expect(page.getByTestId(`catalog-rule-${rule}`)).toContainText('per night at your base rate with this discount')
        await expect(page.getByTestId('catalog-add-discount')).toHaveText('Add')
        if (section === 'early-bird') {
          await expectDashboardFont(page.getByText('per night at your base rate with this discount', { exact: false }).first(), '400')
        }
        await picture(section)
        if (section === 'trip-length') {
          await expect(page.getByTestId('catalog-rule-3')).toHaveCount(0)
          await expect(page.getByTestId('catalog-rule-4')).toHaveCount(0)
        }
        if (section === 'early-bird') {
          const requests: string[] = []
          // Help comes from the price document. The other tabs' documents can be read ahead while the page is idle.
          const tabReads = new Set((await page.getByTestId('dashboard-nav').getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))))
            .flatMap(to => { const level = to ? resolveDashboardRoute(to) : undefined; return level ? [new URL(level.documentPath, page.url()).href] : [] }))
          const onRequest = (request: { url(): string; method(): string }) => {
            const url = request.url()
            if (new URL(url).pathname.startsWith('/api/') && !(request.method() === 'GET' && tabReads.has(url))) requests.push(url)
          }
          page.on('request', onRequest)
          await page.getByTestId('catalog-learn-more').click()
          await expect(page.getByTestId('catalog-explanation')).toContainText('Blawby counts a month as 30 days')
          await expectDashboardFont(page.getByText(/Blawby counts a month as 30 days/), '400')
          await picture('learn-more')
          await page.getByTestId('dashboard-sheet-close').click()
          await expect(page.getByTestId('catalog-explanation')).toHaveCount(0)
          page.off('request', onRequest)
          expect(requests).toEqual([])
        }
        await page.getByTestId('catalog-add-discount').click()
        await expect(page).toHaveURL(new RegExp(`/price/${section}/new$`))
        const threshold = page.getByRole(section === 'early-bird' ? 'combobox' : 'spinbutton', { name: label, exact: true })
        await expect(threshold).toBeVisible()
        if (section === 'trip-length') {
          await threshold.fill('6')
          await page.getByRole('button', { name: 'Minimum nights +', exact: true }).click()
          await expect(threshold).toHaveValue('8')
          await page.getByRole('textbox', { name: 'Discount (%)' }).fill('10')
          await expect(page.getByTestId('catalog-save')).toBeEnabled()
          await threshold.fill('28')
          await expect(page.getByText('Use the Weekly or Monthly discount to set a discount for 7 or 28 nights.')).toBeVisible()
          await expect(page.getByTestId('catalog-save')).toBeDisabled()
        }
        await open(page, price)
      }
    }
  } finally {
    try {
      if (calendarRules) expect((await page.request.patch(homeApi, { data: calendarRules })).status()).toBe(200)
    } finally { await release() }
  }
})

test('listing choices, custom link, booking mode and amenities save and reload on a phone', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(60_000)
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-01']!
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize({ width: 375, height: 812 })
  const listing = `/dashboard/${tenant.slug}/products/${home.id}`
  const endpoint = `/api/editor/organizations/${tenant.organizationId}/products/${home.id}`
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  let otherOriginal: Product | undefined
  let original: Product | undefined
  try {
    const before = await page.request.get(endpoint)
    expect(before.status()).toBe(200)
    original = (await before.json()).product as Product
    await open(page, listing)
    await page.getByTestId('catalog-custom-link').click()
    const link = page.getByRole('textbox', { name: 'Custom link', exact: true })
    await expect(link).toHaveValue(original.slug)
    // Before the host types, the public address shows once, under the field, and nothing says it is unchanged.
    await expect(page.getByRole('dialog', { name: 'Custom link', exact: true }).getByText(new RegExp(`^https?://[^ ]+/stays/${original.slug}$`))).toHaveCount(1)
    await expect(page.getByText(/Nothing changed/)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('listing-editor-row-04-custom-link-375.png') })
    await link.fill(original.slug.toUpperCase() + '!')
    await expect(page.getByText(/Nothing changed/)).toBeVisible()
    await expect(page.getByTestId('catalog-save')).toBeDisabled()
    const other = await page.request.get(`/api/editor/organizations/${tenant.organizationId}/products/${tenant.products['cabin-02']!.id}`)
    expect(other.status()).toBe(200)
    otherOriginal = (await other.json()).product as Product
    await link.fill(otherOriginal.slug)
    const refused = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint)
    await page.getByTestId('catalog-save').click()
    expect((await refused).status()).toBe(409)
    await expect(page.getByText('This link is already in use; choose another link.', { exact: true })).toBeVisible()
    const unchanged = await page.request.get(endpoint)
    expect(unchanged.status()).toBe(200)
    expect((await unchanged.json()).product.slug).toBe(original.slug)
    await link.fill(original.slug.toUpperCase() + '!')
    await expect(page.getByText(/Nothing changed/)).toBeVisible()
    await expect(page.getByTestId('catalog-save')).toBeDisabled()
    await expect(page.getByText('This link is already in use; choose another link.', { exact: true })).not.toBeVisible()

    const slug = `${original.slug}-coastal`
    const rawSlug = '!'.repeat(250) + slug.toUpperCase()
    await link.fill(rawSlug)
    await expect(link).toHaveValue(rawSlug)
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint)
    await page.getByTestId('catalog-save').click()
    expect((await saved).status()).toBe(200)
    await open(page, `${listing}/custom-link`)
    await page.reload()
    await expect(link).toHaveValue(slug)
    await expect(page.getByText(new RegExp(`https?://[^ ]+/stays/${slug}`)).last()).toBeVisible()
    const read = await page.request.get(endpoint)
    expect(read.status()).toBe(200)
    expect((await read.json()).product.slug).toBe(slug)
    const oldLink = await page.request.get(`${seededSiteURL('lodging')}/stays/${original.slug}`, { headers: seededSiteHeaders('lodging'), maxRedirects: 0 })
    expect(oldLink.status()).toBe(301)
    expect(new URL(oldLink.headers().location!, baseURL).pathname).toBe(`/stays/${slug}`)
    await page.screenshot({ path: testInfo.outputPath('listing-editor-custom-link-reloaded-375.png') })

    // Opened from the listing, so the app reads and parses the sheet's document itself.
    await open(page, listing)
    await page.getByTestId('catalog-property-type').click()
    // Airbnb's three selects: the kind of place, the types that kind offers, and what guests book.
    const place = page.getByRole('combobox', { name: 'Which is most like your place?', exact: true })
    const type = page.getByRole('combobox', { name: 'Property type', exact: true })
    const choose = async (select: Locator, name: string) => {
      await select.click()
      await page.getByRole('option', { name, exact: true }).click()
    }
    const saveType = async () => {
      const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint)
      await page.getByTestId('catalog-save').click()
      expect((await saved).status()).toBe(200)
      const read = await page.request.get(endpoint)
      expect(read.status()).toBe(200)
      return (await read.json()).product.stay
    }
    await choose(place, 'House')
    await type.click()
    await expect(page.getByRole('option', { name: 'Townhouse', exact: true })).toBeVisible()
    await expect(page.getByRole('option', { name: 'Loft', exact: true })).toHaveCount(0)
    await page.getByRole('option', { name: 'Home', exact: true }).click()
    expect(await saveType()).toMatchObject({ property_type_group: 'houses', property_type: 'house' })
    await open(page, `${listing}/property-type`)
    await expect(place).toContainText('House')
    await expect(type).toContainText('Home')
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-house-types-375.png') })
    // The building's facts are saved only as the server takes them, and each says what is wrong under its field.
    const save = page.getByTestId('catalog-save')
    const floors = page.getByRole('spinbutton', { name: 'How many floors in the building?', exact: true })
    const floor = page.getByRole('spinbutton', { name: 'Which floor is the listing on?', exact: true })
    const year = page.getByRole('textbox', { name: 'Year built', exact: true })
    const size = page.getByRole('textbox', { name: 'Property size', exact: true })
    const unit = page.getByRole('combobox', { name: 'Unit', exact: true })
    const unsaved = async (words: string) => {
      await expect(page.getByText(words, { exact: true })).toBeVisible()
      await expect(save).toBeDisabled()
    }
    await floors.fill('2')
    await floor.fill('3')
    await unsaved("The listing can't be on a higher floor than the building has.")
    await floor.fill('1')
    await year.fill('1990.5')
    await unsaved('Enter a whole year, such as 1990.')
    await year.fill('1990')
    await size.fill('0')
    await unsaved('Enter a size above 0.')
    await size.fill('120')
    await unsaved('Choose a unit for this size.')
    await choose(unit, 'Square meters')
    await size.fill('')
    await unsaved('Enter a size, or set the unit to Not set.')
    await size.fill('120')
    const building = { total_floors: 2, listing_floor: 1, year_built: 1990, property_size: 120, property_size_unit: 'square_meters' }
    expect(await saveType()).toMatchObject({ property_type_group: 'houses', property_type: 'house', ...building })
    await open(page, `${listing}/property-type`)
    // Another kind of place asks for its type again, and is not saved without one.
    await choose(place, 'Apartment')
    await expect(type).not.toContainText('Home')
    await expect(page.getByTestId('catalog-save')).toBeDisabled()
    await choose(type, 'Loft')
    // Another kind keeps what was said of the building.
    expect(await saveType()).toMatchObject({ property_type_group: 'apartments', property_type: 'loft', ...building })
    await open(page, `${listing}/property-type`)
    await page.reload()
    await expect(place).toContainText('Apartment')
    await expect(type).toContainText('Loft')
    await page.screenshot({ path: testInfo.outputPath('listing-editor-property-type-reloaded-375.png') })

    const nextMode = original.stay!.confirmation_mode === 'instant' ? 'review' : 'instant'
    const nextLabel = nextMode === 'review' ? 'Approve all reservations' : 'Instant Book'
    await open(page, `${listing}/booking`)
    await page.getByRole('radio', { name: nextLabel, exact: true }).click()
    const bookingSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint)
    await page.getByTestId('catalog-save').click()
    expect((await bookingSaved).status()).toBe(200)
    await open(page, `${listing}/booking`)
    await page.reload()
    await expect(page.getByRole('radio', { name: nextLabel, exact: true })).toBeChecked()
    const bookingRead = await page.request.get(endpoint)
    expect(bookingRead.status()).toBe(200)
    expect((await bookingRead.json()).product.stay.confirmation_mode).toBe(nextMode)
    await page.screenshot({ path: testInfo.outputPath('listing-editor-booking-reloaded-375.png') })

    await open(page, `${listing}/location`)
    await page.getByTestId('catalog-features').click()
    await expect(page).toHaveURL(url => url.searchParams.get('amenity_group') === 'location')
    await expect(page.getByRole('radio', { name: 'Location features', exact: true })).toBeChecked()
    await expect(page.getByRole('radio', { name: 'All', exact: true })).toBeVisible()
    const beach = page.getByRole('checkbox', { name: 'Beach access', exact: true })
    await beach.click()
    const amenitiesSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    expect((await amenitiesSaved).status()).toBe(200)
    const amenitiesRead = await page.request.get(endpoint)
    expect(amenitiesRead.status()).toBe(200)
    const expectedAmenities = original.stay!.amenities.includes('beach_access') ? original.stay!.amenities.filter(code => code !== 'beach_access') : [...original.stay!.amenities, 'beach_access']
    expect((await amenitiesRead.json()).product.stay.amenities.sort()).toEqual(expectedAmenities.sort())
    await open(page, `${listing}/amenities/add`)
    await page.getByRole('checkbox').first().waitFor()
    const selected = page.getByRole('checkbox', { checked: true })
    while (await selected.count()) await selected.first().uncheck()
    const cleared = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === endpoint)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    expect((await cleared).status()).toBe(200)
    await open(page, `${listing}/amenities`)
    await page.reload()
    await expect(page.getByText('No amenities added yet', { exact: true })).toBeVisible()
    await expect(page.getByTestId('empty-action')).toBeVisible()
    const emptyRead = await page.request.get(endpoint)
    expect(emptyRead.status()).toBe(200)
    expect((await emptyRead.json()).product.stay.amenities).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('listing-editor-amenities-empty-375.png') })
    const sharedSlug = `${original.slug}-shared`
    const otherEndpoint = `/api/editor/organizations/${tenant.organizationId}/products/${tenant.products['cabin-02']!.id}`
    const race = await Promise.all([endpoint, otherEndpoint].map(path => page.request.patch(path, { data: { slug: sharedSlug } })))
    expect(race.map(response => response.status()).sort()).toEqual([200, 409])
    const losing = race.find(response => response.status() === 409)!
    const failureBody = JSON.stringify(await losing.json())
    expect(failureBody).toContain('PRODUCT_SLUG_IN_USE')
    expect(failureBody).toContain(sharedSlug)
    for (const [index, path] of [endpoint, otherEndpoint].entries()) {
      const stored = await page.request.get(path)
      expect(stored.status()).toBe(200)
      expect((await stored.json()).product.slug).toBe(race[index]!.status() === 200 ? sharedSlug : index === 0 ? slug : otherOriginal!.slug)
    }

  } finally {
    try {
      if (otherOriginal) {
        const restoredOther = await page.request.patch(`/api/editor/organizations/${tenant.organizationId}/products/${tenant.products['cabin-02']!.id}`, { data: { slug: otherOriginal.slug } })
        expect(restoredOther.status()).toBe(200)
      }
      if (original) {
        const restored = await page.request.patch(endpoint, { data: { slug: original.slug, stay: { property_type: original.stay!.property_type, property_type_group: original.stay!.property_type_group, total_floors: original.stay!.total_floors, listing_floor: original.stay!.listing_floor,
          year_built: original.stay!.year_built, property_size: original.stay!.property_size, property_size_unit: original.stay!.property_size_unit, confirmation_mode: original.stay!.confirmation_mode, amenities: original.stay!.amenities, amenity_answers: original.stay!.amenity_answers } } })
        expect(restored.status()).toBe(200)
        const restoredRead = await page.request.get(endpoint)
        expect(restoredRead.status()).toBe(200)
        expect((await restoredRead.json()).product.stay.amenity_answers).toEqual(original.stay!.amenity_answers)
      }
    } finally {
      await release()
    }
  }
})

test('the listing editor shows room arrangements, stay pricing and full gallery titles on a phone', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(60_000)
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-01']!
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize({ width: 375, height: 844 })
  const dashboard = `/dashboard/${tenant.slug}`
  const listing = `${dashboard}/products/${home.id}`
  const homeApi = `/api/dashboard/stay-homes/${home.id}`
  const picture = (name: string) => page.screenshot({ path: testInfo.outputPath(`listing-editor-${name}-375.png`) })

  await open(page, `${dashboard}/products?kind=stay`)
  await expect(page.getByRole('heading', { name: 'Your listings', exact: true })).toBeVisible()
  await expect(page.getByText('Shipping and pickup', { exact: true })).toHaveCount(0)
  await picture('listings')
  await open(page, `${dashboard}/products`)
  await expect(page.getByRole('heading', { name: 'Your listings', exact: true })).toBeVisible()

  await open(page, `${listing}/location/pin`)
  await expect(page.getByRole('searchbox', { name: 'Enter your address' })).toBeVisible()
  await expect(page.getByTestId('stay-setup-map')).toHaveAttribute('data-pin-placed', 'false')
  await expect(page.getByTestId('catalog-save')).toBeDisabled()
  await picture('pin')

  // The tenant is locked before the sheet opens: the form keeps the home's updated_at it was drawn with, so a write in between would refuse the save.
  const weekdayApi = `${homeApi}?org=${tenant.slug}`
  const weekdays = async () => {
    const read = await page.request.get(weekdayApi)
    expect(read.status()).toBe(200)
    return (await read.json()).home.calendar_rules.day_of_week_min_nights
  }
  const releaseWeekdays = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const { home: { calendar_rules: savedRules } } = await (await page.request.get(weekdayApi)).json()
  try {
    // A check-in day without its own minimum shows the minimum it inherits, quietly, as Airbnb's Customize by day.
    // The sheet opens over the Availability settings (beside them on a wide screen), whose unset cards read "Not set"; the sheet itself never does.
    await open(page, `${listing}/availability/check-in-day`)
    await expect(page.getByRole('dialog', { name: 'Customize by check-in day' })).toBeVisible()
    const weekdaySheet = page.locator('#dashboard-panel-product-stay-check-in-day-minimums')
    const minimum = weekdaySheet.getByRole('spinbutton', { name: 'Monday', exact: true })
    await expect(minimum).toHaveAttribute('placeholder', '1')
    await expect(weekdaySheet.getByText('Not set', { exact: true })).toHaveCount(0)
    await expect(minimum).toBeVisible()
    const minimumFits = () => minimum.evaluate(element => {
      const input = element as HTMLInputElement
      const style = getComputedStyle(input)
      const canvas = document.createElement('canvas').getContext('2d')!
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      return input.scrollWidth <= input.clientWidth && canvas.measureText(input.placeholder).width <= input.clientWidth
    })
    await expect.poll(minimumFits).toBe(true)
    await picture('weekday')
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(minimum).toBeVisible()
    await expect.poll(minimumFits).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('listing-editor-weekday-1280.png') })
    await page.setViewportSize({ width: 375, height: 844 })
    // Saving one day's minimum sets that day alone; the other six keep using the listing's minimum (-1).
    await page.getByRole('spinbutton', { name: 'Wednesday', exact: true }).fill('3')
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(url => url.pathname === `${listing}/availability/minimum-nights`)
    expect(await weekdays()).toEqual([-1, -1, 3, -1, -1, -1, -1])
    // Emptying the day gives it back the listing's minimum (-1).
    await open(page, `${listing}/availability/check-in-day`)
    const wednesday = page.getByRole('spinbutton', { name: 'Wednesday', exact: true })
    await expect(wednesday).toHaveValue('3')
    await wednesday.fill('')
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(url => url.pathname === `${listing}/availability/minimum-nights`)
    expect(await weekdays()).toEqual([-1, -1, -1, -1, -1, -1, -1])
    // Back from the sheet returns to the minimum it customizes, without saving.
    await open(page, `${listing}/availability/check-in-day`)
    await weekdaySheet.getByTestId('dashboard-navbar-back').click()
    await expect(page).toHaveURL(url => url.pathname === `${listing}/availability/minimum-nights`)
  } finally {
    try {
      expect((await page.request.patch(weekdayApi, { data: { calendar_rules: savedRules } })).status()).toBe(200)
      const restored = await page.request.get(weekdayApi)
      expect(restored.status()).toBe(200)
      expect((await restored.json()).home.calendar_rules).toEqual(savedRules)
    } finally { await releaseWeekdays() }
  }

  await open(page, `${listing}/price/weekly`)
  const discount = page.getByRole('textbox', { name: 'Discount (%)' })
  await discount.fill('20')
  await discount.blur()
  await expect(page.getByRole('heading', { name: 'Weekly discount', exact: true })).toBeVisible()
  await expect(page.getByText('฿1,940 per night at your base rate with this discount', { exact: true })).toBeVisible()
  await picture('discount')

  for (const [path, title] of [['photos', 'All photos'], ['additional-photos', 'Additional photos']] as const) {
    await open(page, `${listing}/photo/${path}`)
    const heading = page.getByRole('heading', { name: title, exact: true })
    await expect(heading).toBeVisible()
    await expect.poll(() => heading.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    if (path === 'additional-photos') await expect(page.getByText('Unassigned photos appear on your listing.')).toBeVisible()
    await picture(path)
  }

  await open(page, `${listing}/house-rules`)
  await expect(page.getByText(/Service animals stay for free/)).toBeVisible()
  await picture('house-rules')

  const calendar = `${dashboard}/calendar/settings/stay`
  const scope = `?product_id=${home.id}`
  for (const [path, name] of [
    [`${listing}/availability/preparation-time`, 'listing-preparation'],
    [`${calendar}/preparation-time${scope}&category=availability`, 'calendar-preparation'],
  ] as const) {
    await open(page, path)
    await expect(page.getByRole('radio', { name: '2 nights before and after' })).toBeVisible()
    await picture(name)
  }

  await open(page, `${calendar}/fees${scope}`)
  const extraGuest = page.getByTestId('catalog-extra-guest')
  await expect(extraGuest).toContainText('No extra-guest fee')
  await extraGuest.click()
  const guests = page.getByRole('spinbutton', { name: 'Guests included' })
  await expect(guests).toHaveValue('')
  await expect(page.getByTestId('catalog-save')).toBeDisabled()
  await guests.fill('2')
  await expect(page.getByTestId('catalog-save')).toBeDisabled()
  await page.getByRole('spinbutton', { name: 'Price per extra guest (THB)' }).fill('25')
  await expect(page.getByTestId('catalog-save')).toBeEnabled()
  await picture('extra-guest')

  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const params = { org: tenant.slug }
  let roomId: string | undefined
  let originalBeds: number | null | undefined
  const place = tenant.locations.cove!
  const locationApi = `/api/dashboard/locations/${place.id}`
  let originalLocation: { address: unknown; latitude: number | null; longitude: number | null } | undefined
  try {
    const invalid = await page.request.patch(homeApi, { params, data: { latitude: 0, longitude: 0 } })
    expect(invalid.status()).toBe(422)
    const afterInvalidPin = await page.request.get(homeApi, { params })
    expect(afterInvalidPin.status()).toBe(200)
    const previous = (await afterInvalidPin.json()).home as { beds: number | null; bedrooms: number | null; bathrooms: number | null; latitude: number | null; longitude: number | null }
    expect(previous).toMatchObject({ latitude: null, longitude: null })
    const location = await page.request.get(locationApi, { params })
    expect(location.status()).toBe(200)
    const { address, latitude, longitude } = (await location.json()).location
    originalLocation = { address, latitude, longitude }
    const setPin = await page.request.patch(homeApi, { params, data: { latitude: 8.052, longitude: 98.898 } })
    expect(setPin.status()).toBe(200)
    // The address opens inside the listing. The unit line keeps the pin; the street line says, as it changes, that saving removes it.
    await open(page, `${listing}/location`)
    await page.getByTestId('catalog-address').click()
    await expect(page).toHaveURL(url => url.pathname === `${listing}/location/address/${place.slug}`)
    const pinNote = page.getByText('Saving this change removes the exact map pin. Guests then see a map of the town or area in this address instead. Search for the address to place the pin again.', { exact: true })
    const unit = page.getByRole('textbox', { name: 'Apt, suite, unit', exact: true })
    const unitLine = 'Unit 2'
    await unit.fill(unitLine)
    await expect(pinNote).toHaveCount(0)
    const street = page.getByRole('textbox', { name: 'Street address', exact: true })
    const streetAddress = await street.inputValue()
    expect(streetAddress).toBeTruthy()
    await street.fill(`${streetAddress} East`)
    await expect(pinNote).toBeVisible()
    await expect(page.getByRole('searchbox', { name: 'Enter your address' })).toBeVisible()
    await picture('manual-address')
    // The saved street typed back is no change to it: the note goes, and saving the unit keeps the pin.
    await street.fill(streetAddress)
    await expect(pinNote).toHaveCount(0)
    const unitSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === locationApi)
    await page.getByTestId('catalog-save').click()
    expect((await unitSaved).status()).toBe(200)
    await expect(page).toHaveURL(url => url.pathname === `${listing}/location`)
    const keptPin = await page.request.get(locationApi, { params })
    expect(keptPin.status()).toBe(200)
    const kept = (await keptPin.json()).location as { latitude: number | null; longitude: number | null; address: { addressLines: string[] } }
    expect(kept).toMatchObject({ latitude: 8.052, longitude: 98.898, address: { addressLines: [streetAddress, unitLine] } })
    // The Location map still draws the place: its pin, or the area guests are shown around it.
    await expect(page.locator('#dashboard-panel-product-location').getByTestId('catalog-pin').locator('[data-testid="map-pin"], [data-testid="map-area"]')).toBeVisible()
    await page.getByTestId('catalog-address').click()
    await expect(page).toHaveURL(url => url.pathname === `${listing}/location/address/${place.slug}`)
    await street.fill(`${streetAddress} East`)
    await expect(pinNote).toBeVisible()
    // A line written under the unit stays, and is saved, once the unit is cleared.
    const building = page.getByRole('textbox', { name: 'Address line 3', exact: true })
    const buildingLine = 'East building'
    await building.fill(buildingLine)
    await unit.fill('')
    await expect(building).toHaveValue(buildingLine)
    // Emptied to be typed again, it stays while it is being typed in.
    await building.fill('')
    await expect(building).toBeFocused()
    await building.fill(buildingLine)
    // A neighbourhood written for Thailand leaves with it: another country hides the line, and it comes back empty.
    const neighbourhood = page.getByRole('textbox', { name: 'Neighbourhood', exact: true })
    const country = async (label: string) => {
      await page.getByRole('combobox', { name: 'Country / region', exact: true }).click()
      await page.getByRole('option', { name: label, exact: true }).click()
    }
    await neighbourhood.fill('Ao Nang')
    const postal = (label: string) => page.getByRole('textbox', { name: label, exact: true })
    await expect(postal('Postal code')).toBeVisible()
    await country('United States')
    await expect(neighbourhood).toHaveCount(0)
    for (const label of ['Apt, suite, unit (if applicable)', 'City / town', 'State / territory', 'ZIP code']) await expect(postal(label)).toBeVisible()
    await expect(postal('Postal code')).toHaveCount(0)
    await country('Thailand')
    await expect(postal('Postal code')).toBeVisible()
    await expect(neighbourhood).toHaveValue('')
    const addressSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === locationApi)
    await page.getByTestId('catalog-save').click()
    expect((await addressSaved).status()).toBe(200)
    await expect(page).toHaveURL(url => url.pathname === `${listing}/location`)
    const savedLocation = await page.request.get(locationApi, { params })
    expect(savedLocation.status()).toBe(200)
    expect((await savedLocation.json()).location).toMatchObject({ latitude: null, longitude: null, address: { addressLines: [`${streetAddress} East`, buildingLine], languageCode: 'en' } })
    expect((await (await page.request.get(locationApi, { params })).json()).location.address.sublocality).toBeUndefined()
    // The same editor opened while creating a home returns to the creation screen.
    await open(page, `${dashboard}/products/new/address/${place.slug}?kind=stay`)
    await expect(page.getByRole('textbox', { name: 'Street address', exact: true })).toHaveValue(`${streetAddress} East`)
    // The sheet's header holds one way out: Back to the screen it names, or Close when that is the screen under it.
    await page.locator('#dashboard-panel-new-product-location-address').locator('[data-testid="dashboard-navbar-back"], [data-testid="dashboard-navbar-close"]').click()
    await expect(page).toHaveURL(url => url.pathname === `${dashboard}/products/new` && url.searchParams.get('kind') === 'stay')
    const moved = await page.request.get(homeApi, { params })
    expect(moved.status()).toBe(200)
    // A home's address is its location's postal lines joined, the building line saved above included.
    expect((await moved.json()).home).toMatchObject({ address: { address: `${streetAddress} East, ${buildingLine}` }, latitude: null, longitude: null })
    // An address chosen in the search replaces the whole of the saved one: its language comes with it, and the old building line goes.
    const replacement = { regionCode: 'TH', languageCode: 'th', addressLines: ['88 ถนนมหาราช'], sublocality: 'ปากน้ำ', locality: 'เมืองกระบี่', administrativeArea: 'กระบี่', postalCode: '81000' }
    await page.route('**/api/dashboard/google-places/autocomplete', route => route.fulfill({ json: { suggestions: [{ google_place_id: 'maharat-88', name: '88 ถนนมหาราช', address_label: 'กระบี่' }] } }))
    await open(page, `${listing}/location/address/${place.slug}`)
    const addressSearch = page.getByRole('searchbox', { name: 'Enter your address' })
    const found = page.getByRole('button', { name: '88 ถนนมหาราช กระบี่', exact: true })
    // A search left without choosing a result changes nothing: the saved address is still on the form, and is what a save keeps.
    await addressSearch.fill('ถนนมหาราช')
    await expect(found).toBeVisible()
    await addressSearch.fill('')
    await expect(street).toHaveValue(`${streetAddress} East`)
    await expect(unit).toHaveValue(buildingLine)
    await unit.fill('Unit 3')
    await building.fill(buildingLine)
    const abandoned = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === locationApi)
    await page.getByTestId('catalog-save').click()
    expect((await abandoned).status()).toBe(200)
    const keptLocation = await page.request.get(locationApi, { params })
    expect(keptLocation.status()).toBe(200)
    expect((await keptLocation.json()).location.address).toEqual({ ...address, addressLines: [`${streetAddress} East`, 'Unit 3', buildingLine] })
    // It is saved whole, its neighbourhood included where the country's form does not ask for one.
    const borough = { regionCode: 'US', languageCode: 'en', addressLines: ['120 Atlantic Avenue'], sublocality: 'Brooklyn', locality: 'New York', administrativeArea: 'NY', postalCode: '11201' }
    for (const chosen of [borough, replacement]) {
      const [line] = chosen.addressLines
      await page.route('**/api/dashboard/google-places/autocomplete', route => route.fulfill({ json: { suggestions: [{ google_place_id: 'chosen', name: line, address_label: chosen.locality }] } }))
      await page.route('**/api/dashboard/google-places/details', route => route.fulfill({ json: { address: chosen } }))
      await open(page, `${listing}/location/address/${place.slug}`)
      // Search leads the sheet, above the fields it fills, and Clear address ends it.
      const sheet = page.getByRole('dialog', { name: 'Address', exact: true })
      await expect(addressSearch).toBeVisible()
      expect(await sheet.locator('input, [role="combobox"], [data-testid="catalog-clear"]').evaluateAll(controls => controls.map(control =>
        control.getAttribute('data-testid') === 'catalog-clear' ? 'Clear address' : control.getAttribute('aria-label')))).toEqual(chosen === borough
        ? ['Enter your address', 'Country / region', 'Street address', 'Apt, suite, unit', 'Address line 3', 'Address line 4', 'Neighbourhood', 'City or town', 'Province or region', 'Postal code', 'Clear address']
        : ['Enter your address', 'Country / region', 'Street address', 'Apt, suite, unit (if applicable)', 'Neighbourhood', 'City / town', 'State / territory', 'ZIP code', 'Clear address'])
      if (chosen === replacement) await captureWholePage(page, testInfo.outputPath('listing-editor-address-us-375.png'))
      await addressSearch.fill(line!)
      await page.getByRole('button', { name: `${line} ${chosen.locality}`, exact: true }).click()
      await expect(street).toHaveValue(line!)
      await expect(neighbourhood).toHaveValue(chosen.sublocality)
      const replaced = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === locationApi)
      await page.getByTestId('catalog-save').click()
      expect((await replaced).status()).toBe(200)
      const replacedLocation = await page.request.get(locationApi, { params })
      expect(replacedLocation.status()).toBe(200)
      expect((await replacedLocation.json()).location.address).toEqual(chosen)
    }
    await open(page, `${listing}/location/address/${place.slug}`)
    await expect(neighbourhood).toHaveValue(replacement.sublocality)
    await captureWholePage(page, testInfo.outputPath('listing-editor-address-thailand-375.png'))

    originalBeds = previous.beds
    expect(previous.beds).toBeNull()
    const room = await page.request.post(`${homeApi}/rooms`, { params, data: { type: 'bedroom' } })
    expect(room.status()).toBe(201)
    roomId = (await room.json()).room.id as string
    const bedsPage = `${listing}/photo/rooms/${roomId}/beds`
    await open(page, bedsPage)
    await expect(page.getByText('Choose the type of beds in this room. Set the listing’s total bed count before adding beds.', { exact: true })).toBeVisible()
    const editBedCount = page.getByTestId('catalog-rooms')
    await expect(editBedCount).toContainText('Edit listing bed count')
    await expect(editBedCount).toContainText('Not set')
    await page.getByRole('button', { name: 'Queen +', exact: true }).click()
    const refused = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `${homeApi}/rooms/${roomId}`)
    await page.getByTestId('catalog-save').click()
    expect((await refused).status()).toBe(409)
    await expect(page.getByRole('alert')).toContainText('The listing bed total must cover its assigned room beds.')
    await picture('sleeping-arrangements-no-total')
    await editBedCount.click()
    await expect(page).toHaveURL(new URL(`${listing}/rooms`, baseURL).href)
    const beds = page.getByRole('spinbutton', { name: 'Beds', exact: true })
    await expect(beds).toHaveValue('')
    await beds.fill('6')
    const totals = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname.endsWith(`/products/${home.id}`))
    await page.getByTestId('catalog-save').click()
    expect((await totals).status()).toBe(200)
    await open(page, `${listing}/rooms`)
    await expect(beds).toHaveValue('6')
    await page.getByTestId(`catalog-${roomId}`).click()
    await expect(page.getByText(/6 of the listing.*6 beds are available to assign here/)).toBeVisible()
    await page.getByRole('button', { name: 'Queen +', exact: true }).click()
    await page.getByRole('button', { name: 'Single +', exact: true }).click()
    await picture('sleeping-arrangements')
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(new URL(`${listing}/photo/rooms/${roomId}`, baseURL).href)
    const saved = await page.request.get(homeApi, { params })
    expect(saved.status()).toBe(200)
    expect((await saved.json()).home).toMatchObject({ bedrooms: previous.bedrooms, beds: 6, bathrooms: previous.bathrooms,
      photo_rooms: [{ id: roomId, sleeping_arrangements: [{ type: 'single', count: 1 }, { type: 'queen', count: 1 }] }],
    })
  } finally {
    try {
      if (originalLocation) {
        const restored = await page.request.patch(locationApi, { params, data: originalLocation })
        expect(restored.status()).toBe(200)
      }
      if (roomId) {
        const removed = await page.request.delete(`${homeApi}/rooms/${roomId}`, { params })
        expect(removed.status()).toBe(200)
      }
      if (originalBeds !== undefined) {
        const restored = await page.request.patch(homeApi, { params, data: { beds: originalBeds } })
        expect(restored.status()).toBe(200)
        const read = await page.request.get(homeApi, { params })
        expect(read.status()).toBe(200)
        expect((await read.json()).home.beds).toBe(originalBeds)
      }
    } finally {
      await release()
    }
  }
})

test('each calendar setting of a home opens from its settings list', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-01']!
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize({ width: 375, height: 812 })
  const settings = (path: string, category: string) => `/dashboard/${tenant.slug}/calendar/settings/stay${path}?product_id=${home.id}&category=${category}`
  // Each editor by its own field, the first of its kind on the screen: the two last-minute editors each show the other's field below their own.
  const editors = {
    'minimum-nights': ['spinbutton', 'Minimum nights'], 'maximum-nights': ['spinbutton', 'Maximum nights'], 'advance-notice': ['radiogroup', 'Advance notice'],
    'preparation-time': ['radiogroup', 'Preparation time'], 'availability-window': ['radiogroup', 'Availability window'], 'gap-nights': ['spinbutton', 'Gap nights'],
    'last-minute-window': ['spinbutton', 'Last-minute window (days)'], 'last-minute-minimum': ['spinbutton', 'Last-minute minimum'], 'check-in-day': ['spinbutton', 'Monday'],
    'restricted-check-in-checkout': ['group', 'Restricted check-in'], 'non-refundable': ['radiogroup', 'Additional policy options'],
  } as const
  for (const [name, section, category, control] of [
    ['pricing', '', 'pricing', 'catalog-nightly'], ['availability', '', 'availability', 'catalog-restricted-check-in-checkout'], ['cancellations', '', 'cancellations', 'catalog-additional'],
    ...Object.keys(editors).map(id => id === 'non-refundable' ? [id, '/cancellation-additional', 'cancellations', 'catalog-save'] as const : [id, `/${id}`, 'availability', 'catalog-save'] as const),
    ['discounts', '', 'discounts', 'catalog-trip-length'],
  ] as const) {
    await open(page, settings(section, category))
    await expect(page.getByTestId(control)).toBeVisible()
    if (name in editors) {
      const [role, label] = editors[name as keyof typeof editors]
      await expect(page.getByRole(role).first()).toHaveAccessibleName(label)
    }
    // A sheet that fits the phone is whole at its height; only what scrolls needs a taller window.
    const path = testInfo.outputPath(`calendar-settings-${name}-375.png`)
    if (section && name !== 'availability-window') await page.screenshot({ path })
    else await captureWholePage(page, path)
  }
  // The listing draws the same policy cards.
  await open(page, `/dashboard/${tenant.slug}/products/${home.id}/cancellation`)
  await expect(page.getByTestId('catalog-additional')).toBeVisible()
  await captureWholePage(page, testInfo.outputPath('calendar-listing-cancellation-policy-375.png'))
})

test('All Homes keeps its grid and settings while a burst queues one document reread', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize(WIDE)
  const connected = Promise.withResolvers<WebSocketRoute>()
  await page.routeWebSocket('**/api/dashboard/guest-inbox/socket?*', socket => {
    socket.onMessage(message => { if (message === 'ping') socket.send('pong') })
    connected.resolve(socket)
  })
  await open(page, `/dashboard/${tenant.slug}/calendar?view=homes`)
  const grid = page.getByTestId('all-homes-grid')
  const settings = page.getByRole('button', { name: 'Calendar settings', exact: true })
  await expect(grid).toBeVisible()
  await expect(settings).toBeVisible()
  const socket = await connected.promise
  const calendar = '/api/dashboard/bookings/calendar'
  const screenRead = (url: URL) => url.pathname === calendar && url.searchParams.get('view') === 'screen'
  const inventoryRead = (url: URL) => url.pathname === calendar && url.searchParams.get('unit') === 'nights'
  await page.getByTestId('all-homes-date-scroll').hover()
  const scrolled = page.waitForResponse(response => inventoryRead(new URL(response.url())))
  await page.mouse.wheel(5_200, 0)
  expect((await scrolled).status()).toBe(200)
  const visibleNight = grid.locator('[data-testid^="night-"]:not([aria-disabled="true"])').first()
  await expect(visibleNight).toBeEnabled()
  const cell = grid.getByTestId((await visibleNight.getAttribute('data-testid'))!)
  const windowStarted = Promise.withResolvers<undefined>()
  const windowRelease = Promise.withResolvers<undefined>()
  await page.route(inventoryRead, async route => {
    windowStarted.resolve(undefined)
    await windowRelease.promise
    await route.continue()
  })
  const started = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
  const release = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
  let reads = 0
  await page.route(screenRead, async route => {
    const index = reads++
    started[index]?.resolve(undefined)
    await release[index]?.promise
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    const document = catalogScreenDocumentSchema.parse(await response.json())
    const operation = document.business_calendar?.operation
    if (operation?.kind !== 'inventory' || !operation.scope) throw new Error('The calendar document needs an All Homes scope')
    operation.scope.all_homes.presentation.settings_label = `Calendar settings (read ${index + 1})`
    await route.fulfill({ response, json: document })
  })
  const signal = () => socket.send(JSON.stringify({
    type: 'business.changed', event_id: crypto.randomUUID(), organization_id: tenant.organizationId, occurred_at: new Date().toISOString(),
  }))
  try {
    signal()
    await started[0]!.promise
    for (let i = 0; i < 4; i++) signal()
    await expect(grid).toBeVisible()
    await expect(settings).toBeEnabled()
    expect(reads).toBe(1)
    release[0]!.resolve(undefined)
    await started[1]!.promise
    await windowStarted.promise
    await expect(grid).toBeVisible()
    await expect(page.getByRole('button', { name: 'Calendar settings (read 1)', exact: true })).toBeEnabled()
    await expect(cell).toBeEnabled()
    windowRelease.resolve(undefined)
    const settled = page.waitForResponse(response => screenRead(new URL(response.url())))
    release[1]!.resolve(undefined)
    expect((await settled).status()).toBe(200)
    await expect(grid).toBeVisible()
    await expect(page.getByRole('button', { name: 'Calendar settings (read 2)', exact: true })).toBeEnabled()
    expect(reads).toBe(2)
  } finally {
    windowRelease.resolve(undefined)
    for (const pending of release) pending.resolve(undefined)
  }
})

test('All Homes and selected-night pricing render from the calendar at phone and desktop widths', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const timing = await page.request.get('/api/dashboard/today', { params: { org: tenant.slug, range: 'today', document: 'true' } })
  expect(timing.status()).toBe(200)
  expect(timing.headers()['x-d1-batch-count']).toBe('1')
  console.log('[64-home Today]', ...['x-total-duration-ms', 'x-d1-duration-ms'].map(key => timing.headers()[key]))
  const home = tenant.products['cabin-01']!
  const root = `/dashboard/${tenant.slug}`
  const today = tenant.seedDay
  const response = await page.request.get('/api/dashboard/bookings/calendar', { params: {
    org: tenant.slug, view: 'all_homes', unit: 'nights', product_id: home.id, from: today, to: addLocalDays(today, 30),
  } })
  expect(response.status(), await response.text()).toBe(200)
  const calendar = homeCalendarWindowSchema.parse(await response.json())
  const night = calendar.homes[0]?.nights.find(entry => entry.date > today && entry.available && entry.price_minor !== null)
  if (!night) throw new Error('The lodging fixture needs a priced open night')
  const { internal_name: internalName, min_nights: minNights } = calendar.homes[0]!.home
  expect(minNights).toBeGreaterThan(0)
  const minimum = `Min ${minNights}`
  const stayBar = async (cabin: '02' | '05' | '13') => {
    const inventory = await page.request.get('/api/dashboard/bookings/calendar', { params: {
      org: tenant.slug, view: 'all_homes', unit: 'nights', product_id: tenant.products[`cabin-${cabin}`]!.id,
      from: today, to: addLocalDays(today, 30),
    } })
    expect(inventory.status()).toBe(200)
    const [stay] = homeCalendarWindowSchema.parse(await inventory.json()).bookings
    expect(stay).toBeDefined()
    return { bar: page.getByTestId(`stay-${stay!.booking_id}`), stay: stay! }
  }
  const [{ bar: compact, stay: compactStay }, { bar: hosting, stay: hostingStay }, { bar: roomy, stay: roomyStay }] = await Promise.all([stayBar('02'), stayBar('05'), stayBar('13')])

  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`stay-host-parity-${name}.png`) })
  const phone = { width: 375, height: 812 }
  const desktop = { width: 1280, height: 900 }
  const gridPath = `${root}/calendar?date=${night.date}`
  const grid = page.getByTestId('all-homes-grid')
  await page.addInitScript(() => {
    const order: string[] = []
    Reflect.set(window, 'calendarBootOrder', order)
    window.addEventListener('dashboard-calendar-frame-visible', () => requestAnimationFrame(() => order.push('first-row')), { once: true })
    document.addEventListener('load', event => {
      if (!(event.target instanceof HTMLScriptElement)) return
      const name = new URL(event.target.src, location.href).pathname.split('/').at(-1)?.split('-')[0]
      if (name && ['AllHomesScreen', 'BusinessCalendarScreen', 'entry'].includes(name)) order.push(name)
    }, true)
  })
  for (const viewport of [desktop, phone]) {
    await page.setViewportSize(viewport)
    const entryUrl = /\/_expo\/static\/js\/web\/entry-[a-f0-9]+\.js$/
    let releaseEntry!: () => void
    const entryReady = new Promise<void>(resolve => { releaseEntry = resolve })
    await page.route(entryUrl, async route => { await entryReady; await route.continue() }, { times: 1 })
    const read = await page.goto(gridPath, { waitUntil: 'commit' })
    const firstFrame = page.locator('[data-first-calendar]')
    const homeFrame = firstFrame.locator(`[data-calendar-home="${home.id}"]`)
    const staticHome = homeFrame.locator('.cf-home')
    const staticDate = firstFrame.locator('[data-calendar-day]').first()
    const staticNight = homeFrame.locator(`[data-calendar-night="${night.date}"]`)
    const staticStay = firstFrame.locator(`[data-calendar-reservation="${compactStay.booking_id}"]`).first()
    const box = async (element: ReturnType<typeof page.locator>) => {
      const rect = await element.boundingBox()
      if (!rect) throw new Error('The calendar comparison requires a painted element')
      return rect
    }
    const expectMinimumBelowName = async (name: typeof staticHome, label: typeof staticHome) => {
      const title = await box(name)
      const subtitle = await box(label)
      expect(subtitle.y).toBeGreaterThanOrEqual(title.y + title.height)
      expect(subtitle.x).toBe(title.x)
    }
    const first = await (async () => {
      try {
        await expect(firstFrame).toBeVisible()
        await expect(staticNight).toBeVisible()
        const staticName = staticHome.locator('.cf-name')
        await expect(staticName).toHaveText(internalName)
        await expect(staticName).toBeVisible()
        const staticMinimum = staticHome.locator('.cf-minimum-label')
        await expect(staticMinimum).toHaveText(minimum)
        await expect(staticMinimum).toBeVisible()
        await expectMinimumBelowName(staticName, staticMinimum)
        await expect(staticHome).not.toContainText(/\b(?:Listed|Unlisted)\b/)
        await expect(staticHome).toHaveAccessibleName(internalName)
        await expect(staticHome).toHaveAccessibleDescription(minimum)
        await page.evaluate(() => document.fonts.ready.then(() => true))
        const date = await staticDate.getAttribute('data-calendar-day')
        await shot(`calendar-static-${viewport.width}`)
        return {
          date, heading: await staticDate.innerText(), night: await staticNight.innerText(),
          home: await staticHome.innerText(), stay: await staticStay.innerText(),
          todayBox: await box(firstFrame.locator('.cf-date-controls:visible').getByText('Today', { exact: true })),
          row: await box(homeFrame), dateBox: await box(staticDate), nightBox: await box(staticNight), stayBox: await box(staticStay),
        }
      } finally {
        releaseEntry()
      }
    })()
    const liveHome = grid.getByTestId(`calendar-home-${home.id}`)
    const liveDate = page.getByTestId(`calendar-day-${first.date}`)
    const liveNight = grid.getByTestId(`night-${home.id}-${night.date}`)
    await expect(liveNight).toBeVisible()
    await expect(firstFrame).toHaveCount(0)
    for (const [before, after] of [[first.heading, liveDate], [first.night, liveNight], [first.home, liveHome], [first.stay, compact]] as const) {
      expect((await after.innerText()).replace(/\s/g, '')).toBe(before.replace(/\s/g, ''))
    }
    const liveToday = page.getByRole('button', { name: 'Today', exact: true })
    for (const [before, after] of [[first.dateBox, await box(liveDate)], [first.nightBox, await box(liveNight)], [first.todayBox, await box(liveToday)]]) {
      for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(before![key] - after![key])).toBeLessThanOrEqual(1)
    }
    expect(Math.abs(first.row.y - (await box(liveHome)).y)).toBeLessThanOrEqual(1)
    const liveStay = await box(compact)
    expect(Math.abs(first.stayBox.x - liveStay.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(first.stayBox.y - liveStay.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(first.stayBox.height - liveStay.height)).toBeLessThanOrEqual(1)
    expect(Math.abs(Math.min(viewport.width, first.stayBox.x + first.stayBox.width) - Math.min(viewport.width, liveStay.x + liveStay.width))).toBeLessThanOrEqual(1)
    if (viewport.width === 375) await shot('stay-host-parity-native-pill-375')
    const shifts = await page.evaluate(() => new Promise<Array<{ value: number; at: number; sources: string[] }>>(resolve => {
      const entries: Array<{ value: number; at: number; sources: string[] }> = []
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & {
          hadRecentInput: boolean; value: number; sources: Array<{ node: Node | null }>
        }>) {
          if (entry.hadRecentInput) continue
          entries.push({ value: entry.value, at: entry.startTime, sources: entry.sources.map(({ node }) => {
            const element = node instanceof Element ? node : node?.parentElement
            return element ? element.getAttribute('data-testid') ?? element.getAttribute('class') ?? element.tagName : ''
          }) })
        }
      })
      observer.observe({ type: 'layout-shift', buffered: true })
      requestAnimationFrame(() => requestAnimationFrame(() => { observer.disconnect(); resolve(entries) }))
    }))
    const score = shifts.reduce((total, entry) => total + entry.value, 0)
    if (score) console.log('[All Homes layout shifts]', viewport.width, JSON.stringify(shifts))
    expect(score, JSON.stringify(shifts)).toBe(0)
    expect(read?.status()).toBe(200)
    const initial = await read!.text()
    const entryPreloads = [...initial.matchAll(/<link rel="preload" as="script" href="([^"]+)">/g)].filter(match => entryUrl.test(match[1]!))
    expect(entryPreloads).toHaveLength(1)
    const order = await page.evaluate(() => Reflect.get(window, 'calendarBootOrder') as string[])
    expect(order.filter(name => name === 'entry')).toHaveLength(1)
    for (const name of ['first-row', 'AllHomesScreen', 'BusinessCalendarScreen']) {
      expect(order.filter(entry => entry === name), JSON.stringify(order)).toHaveLength(1)
      expect(order.indexOf(name), JSON.stringify(order)).toBeLessThan(order.indexOf('entry'))
    }
    console.log(`[64-home All Homes ${viewport.width}]`, ...['x-total-duration-ms', 'x-d1-duration-ms', 'x-d1-batch-count'].map(key => read?.headers()[key]))
    const liveName = liveHome.getByText(internalName, { exact: true })
    const liveMinimum = liveHome.getByText(minimum, { exact: true })
    await expect(liveName).toBeVisible()
    await expect(liveMinimum).toBeVisible()
    await expect(liveMinimum).toHaveCSS('line-height', '13px')
    await expectMinimumBelowName(liveName, liveMinimum)
    await expect(liveHome).not.toContainText(/\b(?:Listed|Unlisted)\b/)
    await expect(liveHome.getByTestId(/^status-dot-/)).toHaveCount(0)
    await expect(liveHome).toHaveRole('link')
    await expect(liveHome).toHaveAccessibleName(internalName)
    await expect(liveHome).toHaveAccessibleDescription(minimum)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const caption = compact.getByTestId('calendar-reservation-caption')
    // A stay with money still to pay says so at the end of its bar, not in the caption, and in full in its description.
    expect(compactStay.dues?.length).toBeTruthy()
    await expect(caption).toHaveText(compactStay.label)
    await expect(compact.getByTestId(`stay-due-${compactStay.booking_id}`).first()).toBeVisible()
    await expect(compact).toHaveAccessibleDescription(new RegExp(`${compactStay.dues!.some(due => due.owed) ? 'Payment overdue' : 'Payment upcoming'}.*${compactStay.status_label ?? ''}`))
    await expect(compact.getByText(compactStay.label, { exact: true })).toBeVisible()
    await expect(caption).toHaveCSS('text-overflow', 'ellipsis')
    await expect(caption).toHaveCSS('opacity', '1')
    if (viewport.width === 1280) {
      const wideCaption = roomy.getByTestId('calendar-reservation-caption')
      // A bar with room for it writes the amount owed from the first night after the name.
      const owing = roomyStay.dues?.find(due => due.from === roomyStay.check_in_date)
      if (owing) {
        await expect(wideCaption).toHaveText(roomyStay.label)
        await expect(roomy.getByTestId(`stay-due-${roomyStay.booking_id}`).first()).toHaveText(owing.label)
      }
      await expect(roomy).toHaveAccessibleDescription(new RegExp(roomyStay.status_label!))
      expect(await wideCaption.evaluate(label => label.scrollWidth)).toBeLessThanOrEqual(await wideCaption.evaluate(label => label.clientWidth))
    }
    await expectDashboardFont(liveMinimum)
    const checkout = grid.getByTestId(`night-${compactStay.product_id}-${compactStay.check_out_date}`).getByText(/\d/)
    await expectDashboardFont(checkout, '400')
    expect(await checkout.evaluate(node => node.scrollWidth)).toBe(await checkout.evaluate(node => node.clientWidth))
    const ordinaryCell = grid.getByTestId(`night-${home.id}-${night.date}`)
    const checkoutCell = grid.getByTestId(`night-${compactStay.product_id}-${compactStay.check_out_date}`)
    await ordinaryCell.screenshot({ path: testInfo.outputPath(`stay-host-parity-ordinary-cell-${viewport.width}.png`) })
    await checkoutCell.screenshot({ path: testInfo.outputPath(`stay-host-parity-checkout-cell-${viewport.width}.png`) })
    if (viewport.width === 375) {
      const homeBox = await box(liveHome)
      for (const label of [liveName, liveMinimum]) {
        const dimensions = await label.evaluate((node, homeBox) => {
          const bounds = node.getBoundingClientRect()
          const text = document.createRange()
          text.selectNodeContents(node)
          const lines = [...text.getClientRects()]
          return { lines: new Set(lines.map(line => line.top)).size,
            fits: lines.every(line => line.left >= Math.max(bounds.left, homeBox.x) && line.right <= Math.min(bounds.right, homeBox.x + homeBox.width)) }
        }, homeBox)
        expect(dimensions).toEqual({ lines: 1, fits: true })
      }
      await liveHome.screenshot({ path: testInfo.outputPath('stay-host-parity-home-minimum-375.png') })
    }
    await shot(`all-homes-${viewport.width}`)
    if (viewport.width === 1280) {
      await open(page, `${root}/calendar?date=${today}`)
      await expect(hosting.getByText(hostingStay.label, { exact: true })).toBeVisible()
      await expect(hosting).toHaveAccessibleDescription(/Currently hosting$/)
    }
  }

  const cpu = await page.context().newCDPSession(page)
  await cpu.send('Network.enable')
  await cpu.send('Network.setCacheDisabled', { cacheDisabled: true })
  await cpu.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  let pausedEntries = 0
  cpu.on('Fetch.requestPaused', () => { pausedEntries++ })
  const holdEntry = async () => {
    pausedEntries = 0
    await cpu.send('Fetch.enable', { patterns: [{ urlPattern: '*/_expo/static/js/web/entry-*.js', requestStage: 'Request' }] })
    // Chromium releases active requests and disposes abandoned requests from the previous document.
    return () => cpu.send('Fetch.disable')
  }
  const tapClock = (target: Locator) => target.evaluate(node => {
    node.addEventListener('click', () => sessionStorage.setItem('calendar-tap-at', String(performance.timeOrigin + performance.now())), { once: true })
  })
  const elapsed = () => page.evaluate(() => performance.timeOrigin + performance.now() - Number(sessionStorage.getItem('calendar-tap-at')))
  const releaseReservation = await holdEntry()
  let reservationPane: Locator
  let reservationNavigation: number
  try {
    await page.goto(gridPath, { waitUntil: 'commit' })
    const bar = page.locator(`a[data-calendar-reservation="${compactStay.booking_id}"]`).first()
    const href = await bar.getAttribute('href')
    if (!href) throw new Error('The opening reservation needs a real destination')
    const target = resolveDashboardLevels(href).at(-1)!
    reservationPane = page.locator('#dashboard-panel-' + target.id)
    await expect.poll(() => pausedEntries).toBeGreaterThan(0)
    const openingEntries = pausedEntries
    await tapClock(bar)
    await bar.click({ noWaitAfter: true })
    await page.waitForURL(new URL(href, baseURL!).href, { waitUntil: 'commit' })
    reservationNavigation = await elapsed()
    await expect.poll(() => pausedEntries).toBeGreaterThan(openingEntries)
    await expect(reservationPane).toHaveCount(0)
  } finally {
    await releaseReservation()
  }
  await expect(reservationPane!.getByRole('heading', { level: 2 }).first()).toBeVisible()
  const reservationContent = await elapsed()
  await shot('calendar-held-reservation-375')

  const releaseNight = await holdEntry()
  let nightFeedback: number
  try {
    await page.goto(gridPath, { waitUntil: 'commit' })
    const target = page.locator(`[data-calendar-home="${home.id}"] button[data-calendar-night="${night.date}"]`)
    await tapClock(target)
    await target.click()
    await expect(target).toHaveAttribute('aria-pressed', 'true')
    nightFeedback = await elapsed()
    await expect(grid).toHaveCount(0)
    await shot('calendar-held-selection-375')
  } finally {
    await releaseNight()
  }
  const edit = page.getByRole('button', { name: 'Edit selected nights', exact: true })
  await expect(edit).toBeVisible()
  await expect(grid.getByTestId(`night-${home.id}-${night.date}`)).toHaveAttribute('aria-selected', 'true')
  console.log('[All Homes held entry taps]', JSON.stringify({ width: 375, cpu: 4, reservationNavigation: reservationNavigation!, reservationContent, nightFeedback: nightFeedback!, nightSelection: await elapsed() }))
  await cpu.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  const reads: string[] = []
  page.on('request', request => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/dashboard/stay-homes/nights') reads.push(request.url())
  })
  const nightRead = (url: URL) => url.pathname === '/api/dashboard/stay-homes/nights' && !url.searchParams.has('concern')
  let responseReleased = false
  await page.route(nightRead, async route => {
    const [response] = await Promise.all([route.fetch(), new Promise(resolve => setTimeout(resolve, 300))])
    responseReleased = true
    await route.fulfill({ response })
  }, { times: 1 })
  const requested = page.waitForResponse(res => nightRead(new URL(res.url())) && res.request().method() === 'GET')
  const selected = page.locator('#dashboard-panel-stay-nights')
  const price = selected.getByTestId('catalog-night-price')
  await edit.click()
  await expect(selected.getByRole('heading', { name: formatCalendarRange(night.date, night.date, 'en', today), exact: true })).toBeVisible()
  // While the nights are read the sheet names their date; Close is its only control, so the read takes none away.
  await expect(selected.getByRole('link').and(page.locator(':not([data-testid="dashboard-navbar-close"])')).or(selected.locator('[data-testid^="dashboard-menu-"], [role="radio"]'))).toHaveCount(0)
  expect(responseReleased).toBe(false)
  const selectedRead = await requested
  expect(selectedRead.status()).toBe(200)
  const timings = selectedRead.headers()
  expect(timings['x-d1-batch-count']).toBe('1')
  expect(timings['x-d1-single-count']).toBe('0')
  await expect(price).toHaveAttribute('role', 'link')
  const editorPaths = ['price', 'minimum'].map(concern => {
    const url = new URL(selectedRead.url())
    url.searchParams.set('concern', concern)
    return url.pathname + url.search
  })
  const { documents } = catalogScreenDocumentSchema.parse(await selectedRead.json())
  expect(Object.keys(documents!)).toEqual(editorPaths)
  await shot('selected-nights-375')
  expect(reads).toEqual([selectedRead.url()])
  const priceRead = page.waitForResponse(new URL(editorPaths[0]!, selectedRead.url()).href)
  await price.click()
  const amount = formatMinorAmount(night.price_minor!, tenant.currency, 'en', 'omit_whole_fraction')
  await expect(page.getByText(`Current guest total before taxes · ${amount}`, { exact: false })).toBeVisible()
  const checked = await priceRead
  expect(checked.status()).toBe(200)
  expect(catalogScreenDocumentSchema.parse(await checked.json())).toEqual(catalogScreenDocumentSchema.parse(documents![editorPaths[0]!]))
  expect(reads).toEqual([selectedRead.url(), checked.url()])
  await shot('selected-price-375')
  await page.setViewportSize(desktop)
  await shot('selected-price-1280')

  // The gear on All Homes opens Settings listing the homes the host manages, each with its cover photo, then the workspace's availability.
  await page.setViewportSize(phone)
  await open(page, gridPath)
  await page.getByRole('button', { name: 'Calendar settings', exact: true }).click()
  await page.waitForURL(url => url.pathname === `${root}/calendar/settings`)
  const homeRow = page.getByTestId(`catalog-${home.id}`)
  await expect(homeRow).toBeVisible()
  await expect(homeRow.locator('img')).toHaveAttribute('src', /\S/)
  await expect(page.getByTestId('catalog-availability')).toBeVisible()
  await captureWholePage(page, testInfo.outputPath('calendar-settings-homes-375.png'))
  await homeRow.click()
  await expect(page.getByTestId('catalog-nightly')).toBeVisible()

  // With no night selected, a home's name opens the same settings for that home.
  await open(page, gridPath)
  const homeName = grid.getByRole('link', { name: 'Cabin 01', exact: true })
  const homeLink = await homeName.getAttribute('href')
  await homeName.click()
  await expect(page).toHaveURL(url => url.pathname === `${root}/calendar/settings/stay` && url.searchParams.get('product_id') === home.id && url.pathname + url.search === homeLink)
  await expect(page.getByTestId('catalog-nightly')).toBeVisible()

  const windowPath = `${root}/calendar/settings/stay/availability-window?product_id=${home.id}&category=availability`
  await open(page, windowPath)
  const allDates = page.getByRole('radio', { name: 'All future dates', exact: true })
  await allDates.scrollIntoViewIfNeeded()
  await expect(allDates).toBeInViewport()
  await shot('availability-window-1280')
  await page.setViewportSize(phone)
  await allDates.scrollIntoViewIfNeeded()
  await expect(allDates).toBeInViewport()
  await shot('calendar-111-airbnb-availability-window-expanded-375')

  await open(page, gridPath)
  await grid.getByTestId(`night-${home.id}-${night.date}`).click()
  await page.route(nightRead, route => route.fulfill({ status: 503, json: { message: 'The selected nights could not be read' } }), { times: 1 })
  await edit.click()
  await expect(selected.getByRole('heading', { name: formatCalendarRange(night.date, night.date, 'en', today), exact: true })).toBeVisible()
  const retry = selected.getByRole('button', { name: 'Try again', exact: true })
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(price).toHaveAttribute('role', 'link')

  const releaseStaleNight = await holdEntry()
  const bookedDate = compactStay.check_in_date > night.date ? compactStay.check_in_date : night.date
  expect(bookedDate < compactStay.check_out_date).toBe(true)
  try {
    await page.goto(gridPath, { waitUntil: 'commit' })
    await expect.poll(() => pausedEntries).toBeGreaterThan(0)
    const opening = page.locator('[data-first-calendar]')
    const booked = opening.locator(`[data-calendar-home="${tenant.products['cabin-02']!.id}"] [data-calendar-night="${bookedDate}"]`)
    // The static frame is stale. Keep the real booked night in the live document.
    await booked.evaluate(node => {
      const stale = document.createElement('button')
      stale.type = 'button'
      stale.className = node.className
      stale.textContent = '฿2,550'
      stale.setAttribute('data-calendar-night', node.getAttribute('data-calendar-night')!)
      stale.setAttribute('data-calendar-select', '')
      stale.setAttribute('aria-pressed', 'false')
      node.parentElement!.querySelectorAll('[data-calendar-reservation]').forEach(bar => bar.remove())
      node.replaceWith(stale)
    })
    await booked.click()
    await expect(booked).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await releaseStaleNight()
  }
  await expect(page.locator('[data-first-calendar]')).toHaveCount(0)
  await expect(compact).toBeVisible()
  await expect(grid.locator('[aria-selected="true"]')).toHaveCount(0)
  await expect(edit).toHaveCount(0)
  await expect(page).toHaveURL(new URL(gridPath, baseURL!).href)

  const releaseDuringPress = await holdEntry()
  try {
    await page.goto(gridPath, { waitUntil: 'commit' })
    const opening = page.locator('[data-first-calendar]')
    const target = opening.locator(`[data-calendar-home="${home.id}"] button[data-calendar-night="${night.date}"]`)
    await target.hover()
    await page.mouse.down()
    await releaseDuringPress()
    await expect(grid).toBeAttached()
    await expect(target).toBeVisible()
    await page.mouse.up()
    await expect(opening).toHaveCount(0)
    await expect(grid.getByTestId(`night-${home.id}-${night.date}`)).toHaveAttribute('aria-selected', 'true')
    await expect(edit).toBeVisible()
  } finally {
    await releaseDuringPress()
    await cpu.send('Network.setCacheDisabled', { cacheDisabled: false })
    await cpu.detach()
  }
})

test('Messages keep one row layout for every kind at 375 px', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize({ width: 375, height: 812 })
  // The page's own read is the only one: the list arrives with it, and the shell asks for it no more.
  const listPath = resolveDashboardRoute(`/dashboard/${tenant.slug}/messages`)!.documentPath
  const listReads: string[] = []
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname + url.search === listPath) listReads.push(url.href) })
  const readOnce = async () => {
    const payload = JSON.parse(await page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`).textContent() ?? '') as { paint: { documents: Record<string, unknown> } }
    expect(payload.paint.documents[listPath]).toBeDefined()
    expect(listReads).toEqual([])
  }
  await open(page, `/dashboard/${tenant.slug}/messages`)
  const rows = page.locator('[data-testid^="inbox-thread:"]')
  await expect(rows.first()).toBeVisible()
  await readOnce()
  for (const row of await rows.all()) {
    const title = row.locator('[data-testid^="inbox-name:"]')
    const avatar = row.locator('[data-testid^="inbox-avatar:"]')
    await expect(avatar).toBeVisible()
    // Every row shows its photo or, until a photo has drawn and where there is none, its initial: no row is left without an avatar.
    await expect(avatar.getByText(/^\S$/u).or(avatar.locator('[data-testid^="inbox-photo:"]')).first()).toBeVisible()
    expect((await row.locator('[data-testid^="inbox-time:"]').boundingBox())!.x).toBeGreaterThan((await title.boundingBox())!.x)
  }
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-legal-messages-375.png') })
  // A browser's first visit, before its cookie names the reader's zone, says the times every later visit does.
  const times = () => page.locator('[data-testid^="inbox-time:"]').allTextContents()
  const first = await times()
  await expect.poll(async () => (await page.context().cookies()).some(cookie => cookie.name === VIEWER_TIMEZONE_COOKIE)).toBe(true)
  await page.reload()
  await expect(rows.first()).toBeVisible()
  expect(await times()).toEqual(first)
  await readOnce()
  await rows.first().locator('[data-testid^="inbox-open:"]').click()
  await expect(page.getByTestId('conversation-header')).toBeVisible()
  const bubble = page.locator('[data-testid^="conversation-bubble:"]').first()
  const actions = page.locator('[data-testid^="conversation-actions:"]').first()
  await expect(bubble).toBeVisible()
  await expect(actions).toBeInViewport()
  const bubbleBox = (await bubble.boundingBox())!
  const actionsBox = (await actions.boundingBox())!
  expect(actionsBox.x).toBeGreaterThanOrEqual(bubbleBox.x + bubbleBox.width - 1)
  expect(actionsBox.y).toBeLessThan(bubbleBox.y + bubbleBox.height)
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-legal-thread-375.png') })
})

test('Today and Messages show accurate reservation details at phone and desktop widths', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const home = tenant.products['cabin-01']!
  const otherHome = tenant.products['cabin-04']!
  const root = `/dashboard/${tenant.slug}`
  const today = tenant.seedDay
  const response = await page.request.get('/api/dashboard/bookings/calendar', { params: {
    org: tenant.slug, view: 'all_homes', unit: 'nights', product_ids: JSON.stringify([home.id, otherHome.id]), from: today, to: addLocalDays(today, 30),
  } })
  expect(response.status(), await response.text()).toBe(200)
  const { bookings, homes } = homeCalendarWindowSchema.parse(await response.json())
  const stay = bookings.find(entry => entry.product_id === home.id && entry.status === 'confirmed' && entry.check_in_date > today && entry.conversation_id)
  if (!stay?.conversation_id) throw new Error('The lodging fixture needs a confirmed stay with a conversation')
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`stay-host-parity-${name}.png`) })
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page, root + '?range=upcoming')
  await expect(page.getByText(/upcoming reservations/)).toBeVisible()
  const upcoming = bookings.filter(entry => entry.product_id === home.id).sort((a, b) => a.check_in_date.localeCompare(b.check_in_date))
  const next = upcoming[1]!
  const other = bookings.filter(entry => entry.product_id === otherHome.id).sort((a, b) => a.check_in_date.localeCompare(b.check_in_date))[1]!
  const line = page.getByTestId(`line:booking:${next.booking_id}`)
  const cleaningLine = async (card = line) => (await card.textContent())?.split(' · ')[1]
  // These homes have no cleaner: their cleans are the host's own, with nobody to confirm.
  await expect.poll(cleaningLine).toBe('Not cleaned yet')
  const unaccepted = page.getByTestId(`line:booking:${other.booking_id}`)
  await expect.poll(() => cleaningLine(unaccepted)).toBe('Not cleaned yet')
  for (const card of [line, unaccepted]) await expect(card).not.toContainText('no cleaner confirmed')
  await line.scrollIntoViewIfNeeded()
  await captureWholePage(page, testInfo.outputPath('stay-host-parity-upcoming-375.png'))
  await unaccepted.scrollIntoViewIfNeeded()
  await shot('upcoming-unaccepted-375')

  const messages = `${root}/messages`
  await open(page, messages)
  const list = page.locator('#dashboard-panel-organization-messages')
  await expect(list.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible()
  await shot('messages-375')
  const thread = `${messages}/${stay.conversation_id}`
  await open(page, thread)
  const details = page.getByRole('button', { name: 'Details', exact: true })
  await expect(details).toBeVisible()
  await shot('conversation-375')
  await details.click()
  const sheet = page.getByTestId('conversation-sheet')
  const trip = sheet.getByRole('heading', { name: 'Trip details', exact: true })
  const show = sheet.getByRole('button', { name: /Show reservation/ })
  const people = sheet.getByRole('heading', { name: 'In this conversation', exact: true })
  await expect(trip).toBeVisible()
  await expect(show).toBeVisible()
  await expect(show.getByText('Krabi', { exact: true })).toBeVisible()
  await expect(show.getByText('Cabin 01', { exact: true })).toBeVisible()
  const homeYear = localDateAt(new Date(), homes.find(row => row.home.product_id === stay.product_id)!.home.timezone).slice(0, 4)
  const tripDates = new Intl.DateTimeFormat('en', { timeZone: 'UTC', month: 'short', day: 'numeric',
    ...([stay.check_in_date, stay.check_out_date].some(day => day.slice(0, 4) !== homeYear) ? { year: 'numeric' } : {}),
  }).formatRange(new Date(stay.check_in_date), new Date(stay.check_out_date))
  await expect(show).toContainText(` · ${tripDates}`)
  await expect.poll(() => show.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await expect(people).toBeVisible()
  // Let the sheet slide fully into view without scrolling any of its contents.
  await expect(sheet).toBeInViewport({ ratio: 1 })
  await expect(trip).toBeInViewport({ ratio: 1 })
  await expect(show).toBeInViewport({ ratio: 1 })
  await expect(people).toBeInViewport({ ratio: 1 })
  const titleBox = (await trip.boundingBox())!
  const cardBox = (await show.boundingBox())!
  const peopleBox = (await people.boundingBox())!
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(cardBox.y)
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(peopleBox.y)
  await shot('trip-details-375')
  await show.click()
  const record = page.locator('#dashboard-panel-booking-details')
  await expect(record.getByRole('heading', { name: 'Reservation', exact: true })).toBeVisible()
  await record.getByTestId('catalog-added').scrollIntoViewIfNeeded()
  await expect(record.getByTestId('catalog-added')).toContainText('Booking date')
  await shot('booking-date-375')
  const nights = calendarDayOffset(stay.check_in_date, stay.check_out_date)
  await record.getByTestId('catalog-total').scrollIntoViewIfNeeded()
  await expect(record.getByTestId('catalog-total')).toContainText(`Total for ${nights} nights`)
  await captureWholePage(page, testInfo.outputPath('stay-host-parity-booking-total-375.png'))

  await page.setViewportSize({ width: 1280, height: 900 })
  await expectPanes(page, ['organization-messages', 'organization-messages-thread', 'booking-details'])
  await expect(list.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible()
  const reservationPath = new URL(page.url()).pathname
  await open(page, reservationPath)
  await expectPanes(page, ['organization-messages', 'organization-messages-thread', 'booking-details'])
  expect((await page.reload())?.status()).toBe(200)
  await expectPanes(page, ['organization-messages', 'organization-messages-thread', 'booking-details'])
  const dateTimes = list.locator('[data-testid^="inbox-time:"]')
  await expect(dateTimes.first()).toBeVisible()
  expect(await dateTimes.evaluateAll(elements => elements.every(element => element.getBoundingClientRect().height <= 19.5))).toBe(true)
  expect(await list.locator('[data-testid^="inbox-time:"]').evaluateAll(elements => elements.every(element => element.scrollWidth <= element.clientWidth))).toBe(true)
  await shot('reservation-1280')
  await record.getByTestId('dashboard-record-close').click()
  await expect(page).toHaveURL(url => url.pathname === thread)
  await open(page, reservationPath)
  await page.setViewportSize({ width: 1200, height: 900 })
  await expectPanes(page, ['organization-messages-thread', 'booking-details'])
})

test('Today and Upcoming keep their range controls and card presentation when Expo mounts', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  const tenant = seededTenant('lodging')
  const root = `/dashboard/${tenant.slug}`
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const entry = /\/_expo\/static\/js\/web\/entry-[a-f0-9]+\.js$/
  const appearance = (element: Element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    const { borderRadius, backgroundColor, boxShadow } = getComputedStyle(element)
    return { x, y, width, height, borderRadius, backgroundColor, boxShadow }
  }
  for (const viewport of [PHONE, WIDE]) {
    await page.setViewportSize(viewport)
    for (const range of ['today', 'upcoming'] as const) {
      const scripts = Promise.withResolvers<undefined>()
      await page.route(entry, async route => { await scripts.promise; await route.continue() })
      const first = page.locator('#dashboard-static-frame')
      const ranges = ['today-range-today', 'today-range-upcoming', 'today-tasks']
      let firstControls: Awaited<ReturnType<typeof appearance>>[]
      let firstCard: Awaited<ReturnType<typeof appearance>>
      let cardId: string
      try {
        const response = await page.goto(root + (range === 'today' ? '' : '?range=upcoming'), { waitUntil: 'commit' })
        expect(response?.status()).toBe(200)
        const controls = ranges.map(id => first.locator(`[data-first-part="${id}"]`))
        for (const control of controls) await expect(control).toBeVisible()
        await expect(first.locator(`[data-first-part="today-range-${range}"]`)).toHaveAttribute('aria-current', 'page')
        const card = first.locator('[data-first-card]').first()
        await expect(card.locator('svg')).toBeVisible()
        await expect(first.locator('[data-first-part="today-title"] a').first()).toHaveCSS('text-decoration-line', 'underline')
        await page.evaluate(() => document.fonts.ready)
        firstControls = await Promise.all(controls.map(control => control.evaluate(appearance)))
        cardId = (await card.getAttribute('data-first-card'))!
        firstCard = await card.evaluate(appearance)
      } finally {
        scripts.resolve(undefined)
        await page.unrouteAll({ behavior: 'wait' })
      }
      const live = page.locator('#root')
      await expect(first).toHaveCount(0)
      const controls = ranges.map(id => live.getByTestId(id))
      for (const control of controls) await expect(control).toBeVisible()
      const liveCard = live.getByTestId(cardId).locator('xpath=ancestor-or-self::*[@role="listitem"][1]')
      expect(await Promise.all(controls.map(control => control.evaluate(appearance)))).toEqual(firstControls)
      expect(await liveCard.evaluate(appearance)).toEqual(firstCard)
    }
  }
})

test('Today shows a mid-stay reservation and the host and guest see their own sections', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(60_000)
  let printedItinerary = ''

  const tenant = seededTenant('lodging')
  const root = `/dashboard/${tenant.slug}`
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  // The guest of Cabin 05 has a photo on their account; the others have none.
  const guest = await browser.newContext({ viewport: { width: 375, height: 812 } })
  await loginAs(guest.request, baseURL!, 'user-e2e-lodging-invitee')
  const origin = new URL(baseURL!).origin
  const uploaded = await page.request.post(`/api/editor/organizations/${tenant.organizationId}/media/upload`, { headers: { origin }, multipart: {
    image: { name: 'portrait.avif', mimeType: 'image/avif', buffer: await readFile(new URL('./seed/media/portrait.avif', import.meta.url)) } } })
  expect(uploaded.status(), await uploaded.text()).toBe(200)
  const picture = async (image: string | null) => {
    const updated = await guest.request.post(`${baseURL}/api/auth/update-user`, { headers: { origin }, data: { image } })
    expect(updated.status(), await updated.text()).toBe(200)
  }
  await picture((await uploaded.json() as { public_url: string }).public_url)
  const offer = page.getByTestId('notification-offer')
  await page.addLocatorHandler(offer, () => offer.getByTestId('notification-dismiss').click())
  await page.setExtraHTTPHeaders({ 'x-blawby-timezone': tenant.timezone })
  let conversation = ''
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 })
    // Today is drawn for the day it is read: Eva leaves Cabin 05 two days after the seed's day, and each day has its own arrival.
    const { more, left, cabin, letter } = [
      { more: 'stays for 2 more days', left: 'Currently hosting · 2 days left', cabin: 'Cabin 28', letter: 'M' },
      { more: 'stays for 1 more day', left: 'Currently hosting · 1 day left', cabin: 'Cabin 08', letter: 'T' },
    ][daysSinceSeed(tenant)]!
    const response = await page.goto(root)
    expect(response?.status()).toBe(200)
    const html = await response!.text()
    const prefix = [...html.matchAll(/data-first-card="([^"]+)"|data-first-part="(today-section:[^"]+)"/g)].map(match => match[1] ?? match[2])
    expect(prefix[0]).toMatch(/^today-item:arrival:/)
    const staying = page.locator('[data-testid^="today-item:staying:"]').filter({ has: page.getByText('Cabin 05', { exact: true }) })
    await expect(staying).toContainText('All day')
    await expect(staying).toContainText(more)
    // A card shows its guest: their photo, or the initial of their name.
    await expect(staying.locator('[data-testid^="guest-letter:"]')).toHaveCount(0)
    const arriving = page.locator('[data-testid^="today-item:arrival:"]').filter({ has: page.getByText(cabin, { exact: true }) })
    await expect(arriving.locator('[data-testid^="guest-letter:"]')).toHaveText(letter)
    const live = await page.locator('#root :is([data-testid^="today-item:"], [data-testid^="today-section:"])')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')))
    expect(live.filter(id => prefix.includes(id ?? ''))).toEqual(prefix)
    await expectDashboardFont(staying.getByText('All day', { exact: true }))
    await staying.scrollIntoViewIfNeeded()
    await captureWholePage(page, testInfo.outputPath(`stay-host-parity-today-${width}.png`))
    const address = await staying.getAttribute('href')
    expect(address).toMatch(new RegExp(`^${root}/messages/[^/?]+/reservation/[^/?]+\\?pane=beside&back=${encodeURIComponent(root)}$`))
    const [thread, booking] = address!.split('?')[0]!.split('/reservation/')
    if (!thread || !booking) throw new Error('Today must name both the conversation and its reservation')
    const reservationPath = `${thread}/reservation/${booking}`
    const journeyRequests: string[] = []
    const observeJourney = (request: import('@playwright/test').Request) => { if (new URL(request.url()).pathname.startsWith('/api/')) journeyRequests.push(new URL(request.url()).pathname + new URL(request.url()).search) }
    page.on('request', observeJourney)
    await staying.click()
    await expect(page).toHaveURL(address!)
    conversation = thread.split('/').at(-1)!
    if (width === 375) {
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const today = tenant.seedDay
      const booked = await page.request.get('/api/dashboard/bookings/calendar', { params: {
        org: tenant.slug, view: 'all_homes', unit: 'nights', product_ids: JSON.stringify([tenant.products['cabin-05']!.id]),
        from: addLocalDays(today, -1), to: addLocalDays(today, 3),
      } })
      expect(booked.status()).toBe(200)
      const { bookings } = homeCalendarWindowSchema.parse(await booked.json())
      const stay = bookings.find(entry => entry.conversation_id === conversation)
      expect(stay).toBeDefined()
      const declared = [`${thread}/reservation/${stay!.booking_id}`, `${thread}/scheduled`]
      const threadURL = resolveDashboardLevels(thread!).at(-1)!.documentPath
      const threadResponse = await page.request.get(threadURL)
      expect(threadResponse.status()).toBe(200)
      expect(catalogScreenDocumentSchema.parse(await threadResponse.json()).read_ahead).toEqual(declared)
      // The reservation names the screens it reads ahead (Manage reservation and the dates) in its own document.
      const reservationResponse = await page.request.get(resolveDashboardRoute(declared[0]!)!.documentPath)
      expect(reservationResponse.status()).toBe(200)
      const reservationAhead = catalogScreenDocumentSchema.parse(await reservationResponse.json()).read_ahead ?? []
      expect(reservationAhead.map(to => to.split('?')[0]!.slice(declared[0]!.length)).sort()).toEqual(['/dates', '/manage'])
      const conversationReads = declared.map(to => resolveDashboardRoute(to)!.documentPath)
      const editReads = reservationAhead.map(to => resolveDashboardRoute(to)!.documentPath)
      const waitForReads = (paths: string[]) => page.waitForFunction(paths => {
        const completed = new Set((performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(entry => entry.responseEnd > 0).map(entry => {
          const url = new URL(entry.name)
          return url.pathname + url.search
        }))
        return paths.every(path => completed.has(path))
      }, paths, { timeout: 10_000 })
      const show = page.getByTestId('conversation-sheet').getByText('Show reservation', { exact: true })
      const detail = page.locator('#dashboard-panel-booking-details').getByText(left, { exact: true })
      await expect(show).toBeVisible()
      const [detailRead, scheduledRead] = conversationReads as [string, string]
      await waitForReads([scheduledRead])
      await expect(detail).not.toBeVisible()
      // The reservation read starts when the host opens it.
      expect(journeyRequests.filter(path => {
        const url = new URL(path, origin)
        return url.pathname === '/api/dashboard/scheduled-guest-messages'
          || (url.pathname === '/api/dashboard/catalog' && url.searchParams.get('booking') === booking)
      }).sort()).toEqual([scheduledRead])
      const beforeShow = journeyRequests.length
      await show.click()
      await expect(page).toHaveURL(reservationPath)
      await expect(detail).toBeVisible()
      // Opening the reservation reads the detail and then its Dates and Manage screens.
      const interaction = '/api/analytics/interactions'
      await waitForReads(editReads)
      await expect.poll(() => journeyRequests.slice(beforeShow)).toContain(interaction)
      const reservationReads = journeyRequests.slice(beforeShow)
      await writeFile(testInfo.outputPath(`stay-host-parity-reservation-requests-${width}.json`), JSON.stringify(reservationReads, null, 2))
      expect(reservationReads.slice().sort()).toEqual([detailRead, ...editReads, interaction].sort())
    }
    const record = page.locator('#dashboard-panel-booking-details')
    await expect(record.getByText(left, { exact: true })).toBeVisible()
    page.off('request', observeJourney)
    // Count across the whole visit so a speculative request would also count.
    const detailPath = resolveDashboardRoute(reservationPath)!.documentPath
    // A wide screen reads it with its conversation, in one request that names both documents.
    const detailReads = await page.evaluate(path => performance.getEntriesByType('resource')
      .map(entry => new URL(entry.name))
      .flatMap(url => [url.pathname + url.search, ...url.searchParams.getAll('path')])
      .filter(url => url === path), detailPath)
    expect(detailReads).toEqual([detailPath])
    await writeFile(testInfo.outputPath(`stay-host-parity-reservation-journey-${width}.json`), JSON.stringify({ detailReads, journeyRequests }, null, 2))

    // Check-in and checkout name the home's zone as Today does, never its offset.
    await expect(record.getByText(/\d{1,2}:\d{2}\s[AP]M Thailand Time$/)).toHaveCount(2)
    await expect(record.getByText(/GMT[+\u2212-]\d/)).toHaveCount(0)
    await expect(record.getByTestId(width === 375 ? 'catalog-message' : 'dashboard-action-message')).toBeVisible()
    // The host's record is Airbnb's host reservation: the guest's itinerary is one Arrival guide row, and the changes are one Manage reservation.
    for (const section of ['Getting there', 'How to get inside', 'House rules', 'Checkout details', 'Visit the Help Center', 'Get a PDF for visa purposes', 'Record a payment']) {
      await expect(record.getByText(section, { exact: true })).toHaveCount(0)
    }
    await expect(record.getByTestId('catalog-itinerary')).toHaveCount(0)
    await expect(record.getByText('Arrival guide', { exact: true })).toBeVisible()
    for (const [id, leaf] of [['record_payment', 'payment'], ['dates', 'dates'], ['cancel', 'cancel'], ['home', 'home']] as const) {
      const manage = record.getByTestId('catalog-manage')
      await manage.scrollIntoViewIfNeeded()
      await expect(manage).toContainText('Manage reservation')
      await manage.click()
      await expect(page).toHaveURL(new RegExp(`${reservationPath}/manage$`))
      await page.locator('#dashboard-panel-booking-manage').getByTestId(`catalog-${id}`).click()
      await expect(page).toHaveURL(new RegExp(`${reservationPath}/${leaf}$`))
      await page.goto(reservationPath)
    }
    // A leaf of the reservation opened from All Homes closes back to that reservation over All Homes, the calendar's view and month kept and the
    // leaf's own query left behind.
    const overAllHomes = `${root}/calendar/reservation/${reservationPath.split('/').at(-1)}`
    const month = tenant.seedDay.slice(0, 7)
    const calendarKept = (url: URL, path: string) => url.pathname === path && url.searchParams.get('view') === 'homes' && url.searchParams.get('month') === month
    await open(page, `${overAllHomes}?${new URLSearchParams({ view: 'homes', month })}`)
    await page.locator('#dashboard-panel-booking-details').getByTestId('catalog-manage').click()
    await expect(page).toHaveURL(url => calendarKept(url, `${overAllHomes}/manage`))
    await page.locator('#dashboard-panel-booking-manage').getByTestId('catalog-dates').click()
    await expect(page).toHaveURL(url => calendarKept(url, `${overAllHomes}/dates`))
    await page.locator('#dashboard-panel-booking-dates').getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page).toHaveURL(url => calendarKept(url, overAllHomes) && [...url.searchParams.keys()].every(key => key === 'view' || key === 'month'))
    // Closing the reservation returns to that same calendar.
    await page.locator('#dashboard-panel-booking-details').getByTestId('dashboard-record-close').click()
    await expect(page).toHaveURL(url => calendarKept(url, `${root}/calendar`))
    await page.goto(reservationPath)
    if (width === 375) {
      await record.getByText(left, { exact: true }).scrollIntoViewIfNeeded()
      await captureWholePage(page, testInfo.outputPath('stay-host-parity-reservation-top-375.png'))
      await record.getByTestId('catalog-manage').scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('stay-host-parity-reservation-actions-375.png') })
    }
    // The Arrival guide opens the guide as the guest reads it, check-in instructions included.
    await record.getByTestId('catalog-arrival-guide').click()
    await expect(page).toHaveURL(url => /\/products\/[^/]+$/.test(url.pathname) && url.searchParams.get('guide') === 'arrival' && url.searchParams.get('editMode') === 'preview')
    await expect(page.getByText('The lockbox code is 4821.', { exact: false }).first()).toBeVisible()
    await page.goto(reservationPath)
    // The home's row carries its photo and opens its public listing.
    const listing = record.getByTestId('catalog-stay-home')
    await expect(listing).toContainText('Cabin 05')
    const href = await listing.getAttribute('href')
    expect(href).toBeTruthy()
    const popup = page.context().waitForEvent('page')
    const expectedDestination = new URL(href!, page.url()).href
    const requested = page.context().waitForEvent('request', { predicate: request => request.url() === expectedDestination })
    await listing.click({ button: 'middle' })
    const navigation = await requested
    expect(navigation.url()).toBe(expectedDestination)
    expect((await navigation.response())?.status()).toBe(200)
    const destination = await popup
    await destination.bringToFront()
    await destination.waitForURL(expectedDestination, { waitUntil: 'domcontentloaded' })
    await expect(destination.getByRole('heading', { level: 1, name: 'Cove Cabin 05', exact: true })).toBeVisible()
    await destination.close()
    await page.bringToFront()
    await expectDashboardFont(record.getByText(left, { exact: true }))
    await page.screenshot({ path: testInfo.outputPath(`stay-host-parity-host-pane-${width}.png`) })

    if (width === 375) {
      // The conversation's document is held back, so Back is read before the conversation arrives and again after it.
      const threadDocument = resolveDashboardLevels(thread!).at(-1)!.documentPath
      let arrive = () => {}
      const arrived = new Promise<void>(resolve => { arrive = resolve })
      await page.route(url => url.pathname + url.search === threadDocument, async route => { await arrived; await route.continue() })
      await open(page, root)
      await expect(staying).toHaveAttribute('href', address!)
      await staying.click()
      await expect(page).toHaveURL(address!)
      const pane = page.locator('#dashboard-panel-organization-messages-thread')
      const back = pane.getByRole('link', { name: 'Back', exact: true })
      await expect(back).toBeVisible()
      await expect(back).toHaveAttribute('href', root)
      await expect(pane.getByTestId('conversation-header')).toHaveCount(0)
      const firstBack = (await back.elementHandle())!
      arrive()
      await expect(pane.getByTestId('conversation-header')).toBeVisible()
      expect(await firstBack.evaluate((node, drawn) => node === drawn, await back.elementHandle())).toBe(true)
      await back.click()
      await expect(page).toHaveURL(new URL(root, baseURL).href)
      await expect(staying).toBeVisible()
      await expect(staying).toHaveAttribute('href', address!)
    }
  }

  try {
    const trip = await guest.newPage()
    await trip.exposeFunction('captureItinerary', (body: string) => { printedItinerary = body })
    await trip.addInitScript(() => {
      window.print = () => { void (window as unknown as { captureItinerary(body: string): Promise<void> }).captureItinerary(document.body.innerText) }
    })
    await dismissPreviewToolbar(trip)
    const activity = '/dashboard/account/activity'
    const reservation = `${activity}/stay/${conversation}`
    await open(trip, reservation)
    await expect(trip).toHaveURL(new URL(reservation, baseURL).href)
    await expect(trip.getByRole('heading', { name: 'Getting there', exact: true })).toBeVisible()
    await expect(trip.getByText('Directions from your host', { exact: true })).toBeVisible()
    await expect(trip.getByText('House manual', { exact: true })).toBeVisible()
    // The address and directions are the guest's: the address copies, and Get directions opens Google Maps at that address.
    await guest.grantPermissions(['clipboard-read', 'clipboard-write'])
    const address = trip.getByTestId('catalog-address')
    const addressText = await address.innerText()
    await address.click()
    const copied = await trip.evaluate(() => navigator.clipboard.readText())
    expect(copied.length).toBeGreaterThan(0)
    expect(addressText).toContain(copied)
    const directions = trip.getByTestId('catalog-directions_link')
    const directionsHref = (await directions.getAttribute('href'))!
    expect(directionsHref).toBe(`https://maps.google.com/maps?${new URLSearchParams({ q: copied })}`)
    // What the tap opens is the app's; where Google then sends it, or whether it answers a CI runner, is Google's.
    const maps = guest.waitForEvent('page')
    const asked = guest.waitForEvent('request', request => request.isNavigationRequest() && request.url() === directionsHref)
    await directions.click()
    await asked
    const destination = await maps
    await destination.close()
    await trip.bringToFront()
    // The guest's own trip keeps its travel itinerary.
    await trip.getByTestId('catalog-itinerary').click()
    await expect.poll(() => printedItinerary).toContain('Travel itinerary')
    expect(printedItinerary).toContain('Cabin 05')
    await trip.screenshot({ path: testInfo.outputPath('stay-host-parity-guest-trip-375.png') })

    const upcoming = new URL(`${activity}/upcoming`, baseURL).href
    await open(trip, activity)
    await trip.getByRole('tab', { name: 'Upcoming', exact: true }).click()
    await expect(trip).toHaveURL(upcoming)
    const list = trip.locator('#dashboard-panel-account-activity-upcoming')
    const row = list.getByTestId(`catalog-stay-${conversation}`)
    await row.click()
    await expect(trip).toHaveURL(url => url.pathname === `${activity}/upcoming/stay/${conversation}`)
    await trip.locator('#dashboard-panel-account-booking-details').getByTestId('dashboard-record-close').click()
    await expect(trip).toHaveURL(upcoming)
    await expect(list.getByRole('tab', { name: 'Upcoming', exact: true, selected: true })).toBeVisible()
    await expect(row).toBeVisible()

    const response = await trip.goto(`${reservation}/agreement/sign`)
    expect(response?.status()).toBe(200)
    const signPath = resolveDashboardRoute(`${reservation}/agreement/sign`)!.documentPath
    const document = await trip.request.get(signPath)
    expect(document.status()).toBe(200)
    const empty = 'There’s no agreement to sign for this booking.'
    const signing = agreementScreenSchema.parse(await document.json())
    // With nothing sent the screen names no kind's document: a stay's is not a Rental agreement, a table's not an Event contract.
    expect(signing).toMatchObject({ mode: 'sign', title: 'Agreement', labels: { agreement_nothing_to_sign: empty } })
    expect(signing.sign).toBeUndefined()
    const payload = JSON.parse((await trip.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`).textContent())!) as { paint: { documents: Record<string, unknown> } }
    expect(payload.paint.documents[signPath]).toEqual(signing)
    await expect(trip.getByRole('heading', { name: empty, exact: true })).toBeVisible({ timeout: 5_000 })
    await trip.screenshot({ path: testInfo.outputPath('stay-host-parity-no-agreement-375.png') })

    // Personal Messages lays out as a workspace's: below three panes the inbox opens its first conversation beside the list, and a reservation's Close keeps its conversation.
    const inbox = '/dashboard/account/messages'
    await trip.setViewportSize({ width: 1024, height: 768 })
    await open(trip, inbox)
    await expect(trip).toHaveURL(url => /^\/dashboard\/account\/messages\/[^/]+$/.test(url.pathname) && !url.searchParams.has('pane'))
    await expect(trip.locator('#dashboard-panel-account-messages')).toBeVisible()
    await expect(trip.locator('#dashboard-panel-account-message')).toBeVisible()
    await trip.screenshot({ path: testInfo.outputPath('stay-host-parity-guest-messages-1024.png') })
    await trip.setViewportSize({ width: 1440, height: 900 })
    const thread = `${inbox}/${conversation}`
    await open(trip, `${thread}/reservation?pane=beside`)
    const record = trip.locator('#dashboard-panel-account-booking-details')
    await expect(record).toBeVisible()
    await record.getByTestId('dashboard-record-close').click()
    await expect(trip).toHaveURL(new URL(thread, baseURL).href)
    await expect(trip.locator('#dashboard-panel-account-message')).toBeVisible()
    await trip.screenshot({ path: testInfo.outputPath('stay-host-parity-guest-reservation-closed-1440.png') })
  } finally {
    await picture(null)
    await guest.close()
  }
})

test('Upcoming opens the guest composer with the complete editable welcome draft', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await dismissPreviewToolbar(page)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), sheet => sheet.getByTestId('notification-dismiss').click())
  await page.setViewportSize(EVIDENCE_PHONE)
  await page.emulateMedia({ colorScheme: 'light' })
  const root = `/dashboard/${tenant.slug}`
  const to = root + '?range=upcoming'
  const messages = root + '/messages'
  await open(page, messages)
  const agendaResponse = await page.request.get(resolveDashboardLevels(to).at(-1)!.documentPath)
  expect(agendaResponse.status()).toBe(200)
  const { screen: agenda } = todayScreenResponseSchema.parse(await agendaResponse.json())
  const cards = agenda.layout.body.children?.find(node => node.id === 'today-list')?.children
  const card = cards?.find(node => node.action?.kind === 'route' && node.action.draft)
  const action = card?.action
  if (!card || action?.kind !== 'route' || !action.draft) throw new Error('Upcoming has no welcome draft for the seeded stay')
  expect(action.draft.length).toBeGreaterThan(800)
  const thread = resolveDashboardLevels(action.to).find(level => level.id === 'organization-messages-thread')
  expect(thread?.documentPath).toMatch(/^\/api\/messages\/[^/]+\/screen\?/)
  const messagesPath = new URL(thread!.documentPath, baseURL).pathname.replace(/\/screen$/, '')
  const replies: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === messagesPath) replies.push(request.url())
  })
  await page.getByTestId('dashboard-nav').getByRole('link', { name: 'Today', exact: true }).click()
  await page.getByTestId('today-range-upcoming').click()
  await expect(page).toHaveURL(new URL(to, baseURL).href)
  await page.getByTestId(card.id).click()
  await expect(page).toHaveURL(new URL(action.to, baseURL).href)
  const composer = page.getByRole('textbox', { name: 'Write a message…' })
  await expect(composer).toHaveValue(action.draft)
  await expect(composer).toBeEditable()
  await expect.poll(() => composer.evaluate(input => input.getBoundingClientRect().height)).toBe(160)
  expect(await composer.evaluate(input => input.scrollHeight > input.clientHeight)).toBe(true)
  await expect(page.getByRole('button', { name: 'Send reply', exact: true })).toBeEnabled()
  await saveDashboardFixesEvidence(page, testInfo, 'today-composer-draft.png')
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-today-draft-375.png') })
  await composer.fill(action.draft + '\nSee you soon!')
  await expect(composer).toHaveValue(action.draft + '\nSee you soon!')
  await composer.fill('Short reply')
  await expect.poll(() => composer.evaluate(input => input.getBoundingClientRect().height)).toBeLessThan(60)
  expect(replies).toEqual([])
})

test('dashboard document 404s render the existing Expo states and return actions', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await dismissPreviewToolbar(page)
  await page.setViewportSize(EVIDENCE_PHONE)
  await page.emulateMedia({ colorScheme: 'light' })
  const unknown = '/dashboard/missing-e2e-workspace'
  for (const path of [unknown, unknown + '/calendar', unknown + '/website/preferences/domains']) {
    expect((await page.goto(path))?.status()).toBe(404)
    await expect(page).toHaveURL(new URL(path, baseURL).href)
    await expect(page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`)).toBeAttached()
    const unavailable = page.getByTestId('dashboard-not-found')
    await expect(unavailable.getByRole('heading')).toHaveText('Page not found')
    await expect(unavailable.getByRole('button', { name: 'Your businesses' })).toBeVisible()
  }
  await saveDashboardFixesEvidence(page, testInfo, 'dashboard-missing-business.png')
  await page.getByRole('button', { name: 'Your businesses' }).click()
  await expect(page).toHaveURL(new URL('/dashboard/select-organization', baseURL).href)

  const preferences = `/dashboard/${tenant.slug}/website/preferences`
  await page.goto(preferences)
  await page.getByTestId('catalog-domains').click()
  await expect(page).toHaveURL(new URL(`${preferences}/domains`, baseURL).href)
  await expect(page.getByRole('heading', { name: 'Domains', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('website-preferences-domains-375.png') })

  const direct = await page.context().newPage()
  await direct.setViewportSize(EVIDENCE_PHONE)
  await direct.emulateMedia({ colorScheme: 'light' })
  const missing = '/dashboard/account/activity/booking/00000000-0000-0000-0000-000000000000'
  expect((await direct.goto(missing))?.status()).toBe(404)
  await expect(direct).toHaveURL(new URL(missing, baseURL).href)
  await expect(direct.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`)).toBeAttached()
  const notFound = direct.getByTestId('dashboard-not-found')
  await expect(notFound.getByRole('heading')).toHaveText('Page not found')
  await saveDashboardFixesEvidence(direct, testInfo, 'dashboard-not-found.png')
  await notFound.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(direct).toHaveURL(new URL(`/dashboard/${tenant.slug}`, baseURL).href)

  const practice = seededTenant('legal')
  const productId = practice.products['family-law']!.id
  const calendar = `/dashboard/${practice.slug}/calendar`
  const query = new URLSearchParams({ view: 'month', product_id: productId })
  const returnTo = `${calendar}?${query}`
  const staleOffice = '00000000-0000-0000-0000-000000000000'
  await open(page, `${returnTo}&location_id=${staleOffice}`)
  await expect(page).toHaveURL(new URL(returnTo, baseURL).href)
  await expect(page.getByTestId('dashboard-nav')).toBeVisible()
  const session = `${calendar}/sessions/new?${query}`
  const response = page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname === '/api/dashboard/sessions/form')
  await page.evaluate(path => {
    history.pushState(null, '', path)
    dispatchEvent(new PopStateEvent('popstate'))
  }, `${session}&location_id=${staleOffice}`)
  expect((await response).status()).toBe(200)
  const form = page.locator('#dashboard-panel-calendar-session')
  await expect(form.getByRole('heading', { name: 'Add availability', exact: true })).toBeVisible()
  await expect(page).toHaveURL(url => url.pathname === `${calendar}/sessions/new` && !url.searchParams.has('location_id'))
  const office = form.getByRole('combobox', { name: 'Office', exact: true })
  await expect(office).toBeVisible()
  await expect(office).toBeEnabled()
  await expect(office).toHaveText('Raleigh Office')
  await form.screenshot({ path: testInfo.outputPath('consultation-stale-office-form-375.png'), animations: 'disabled' })
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page).toHaveURL(new URL(returnTo, baseURL).href)
})

test('missing dashboard records keep Expo chrome, HTTP 404 and their sign-in return path', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const missing = '00000000-0000-0000-0000-000000000000'
  const today = tenant.seedDay
  const inventory = await page.request.get('/api/dashboard/bookings/calendar', { params: {
    org: tenant.slug, view: 'all_homes', unit: 'nights', product_ids: JSON.stringify([tenant.products['cabin-01']!.id]), from: today, to: addLocalDays(today, 30),
  } })
  expect(inventory.status()).toBe(200)
  const stay = homeCalendarWindowSchema.parse(await inventory.json()).bookings.find(booking => booking.conversation_id)
  if (!stay?.conversation_id || !stay.guest_name) throw new Error('The lodging fixture requires a booked conversation with a named guest')
  const conversation = `/dashboard/${tenant.slug}/messages/${stay.conversation_id}`
  const paths = [
    '/dashboard/missing-e2e-workspace',
    `/dashboard/${tenant.slug}/bookings/${missing}`,
    `/dashboard/${tenant.slug}/messages/${missing}`,
    `/dashboard/${tenant.slug}/products/${missing}`,
    `/dashboard/${tenant.slug}/messages/%E0%A4%A`,
    `/dashboard/${tenant.slug}/bookings/not-an-id`,
    `/dashboard/${tenant.slug}/messages/x`,
    `/dashboard/${tenant.slug}/products/x`,
    `${conversation}/reservation/${missing}`,
  ]
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const reservation = `${conversation}/reservation/${stay.booking_id}`
    const valid = await page.goto(reservation)
    expect(valid?.status()).toBe(200)
    expect(valid!.headers()['x-d1-batch-count']).toBe('1')
    const payload = JSON.parse(await page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`).textContent() ?? '') as { paint: { documents: Record<string, unknown> } }
    const third = resolveDashboardLevels(reservation).find(level => level.thirdPane)!
    expect(payload.paint?.documents[third.documentPath]).toBeUndefined()
    await testInfo.attach(`reservation-page-${width}`, { body: JSON.stringify(valid!.headers()), contentType: 'application/json' })
    for (const [index, path] of paths.entries()) {
      await open(page, `/dashboard/${tenant.slug}`)
      const response = await page.goto(path)
      expect(response?.status()).toBe(404)
      await expect(page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`)).toBeAttached()
      const state = page.getByTestId('dashboard-not-found')
      await expect(state.getByRole('heading')).toHaveText('Page not found')
      await expect(state).toContainText('This page is unavailable or you don’t have access to it.')
      await expect(page.getByTestId('dashboard-nav')).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`dashboard-not-found-${index}-${width}.png`) })
      await state.getByRole('button', { name: index === 0 ? 'Your businesses' : 'Back', exact: true }).click()
      await expect(page).toHaveURL(new URL(index === 0 ? '/dashboard/select-organization' : `/dashboard/${tenant.slug}`, baseURL).href)
      await page.goto(path)
      await page.goBack()
      await expect(page).toHaveURL(new URL(index === 0 ? '/dashboard/select-organization' : `/dashboard/${tenant.slug}`, baseURL).href)
    }
  }
  const signedOut = await browser.newContext()
  try {
    const visitor = await signedOut.newPage()
    for (const path of paths) {
      await visitor.goto(path)
      await expect(visitor).toHaveURL(url => url.origin === new URL(baseURL!).origin && url.pathname === '/login'
        && url.searchParams.get('redirect') === path && [...url.searchParams.keys()].length === 1)
      await waitForNuxtHydration(visitor)
      await visitor.getByLabel('Email', { exact: true }).fill(findE2eAuthFixture(E2E_ADMIN_ID).email)
      await visitor.getByLabel('Password', { exact: true }).fill(E2E_PASSWORD)
      const returned = visitor.waitForResponse(response => response.request().isNavigationRequest() && new URL(response.url()).pathname === path)
      await visitor.getByRole('button', { name: /^Sign in with email/ }).click()
      expect((await returned).status()).toBe(404)
      await expect(visitor).toHaveURL(new URL(path, baseURL).href)
      await expect(visitor.getByTestId('dashboard-not-found')).toBeVisible()
      await signedOut.clearCookies()
    }
  } finally {
    await signedOut.close()
  }
})

test('a non-member opening another organization’s delete address gets the Expo business state at HTTP 404', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, 'user-e2e-demo-owner')
  await page.setViewportSize(EVIDENCE_PHONE)
  await page.emulateMedia({ colorScheme: 'light' })
  const path = `/dashboard/account/profile/organizations/${tenant.organizationId}/delete`
  expect((await page.goto(path))?.status()).toBe(404)
  await expect(page).toHaveURL(new URL(path, baseURL).href)
  await expect(page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`)).toBeAttached()
  const unavailable = page.getByTestId('dashboard-not-found')
  await expect(unavailable.getByRole('heading')).toHaveText('Page not found')
  await expect(page.getByText('Only an owner can delete this organization')).toHaveCount(0)
  await saveDashboardFixesEvidence(page, testInfo, 'dashboard-business-delete-not-found.png')
  await unavailable.getByRole('button', { name: 'Your businesses' }).click()
  await expect(page).toHaveURL(new URL('/dashboard/select-organization', baseURL).href)
})

test('a member refused a dashboard page returns to that business’s Today', async ({ page, browser, baseURL }, testInfo) => {
  const tenant = seededTenant('restaurant')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const owner = await browser.newContext()
  const memberId = tenant.memberIds['user-e2e-demo-role-owner']!
  const changeRole = async (role: string) => {
    const response = await owner.request.post(new URL('/api/auth/organization/update-member-role', baseURL).href, {
      headers: authRequestHeaders(baseURL!), data: { organizationId: tenant.organizationId, memberId, role },
    })
    expect(response.status(), await response.text()).toBe(200)
  }
  try {
    await loginAs(owner.request, baseURL!, undefined, tenant.organizationId)
    await changeRole('admin')
    try {
      await loginAs(page.request, baseURL!, 'user-e2e-demo-role-owner', tenant.organizationId)
      await page.setViewportSize(EVIDENCE_PHONE)
      await page.emulateMedia({ colorScheme: 'light' })
      const path = `/dashboard/account/profile/organizations/${tenant.organizationId}/delete`
      expect((await page.goto(path))?.status()).toBe(404)
      await expect(page).toHaveURL(new URL(path, baseURL).href)
      await expect(page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`)).toBeAttached()
      const forbidden = page.getByTestId('dashboard-not-found')
      await expect(forbidden.getByRole('heading')).toHaveText('Page not found')
      await expect(page.getByText('Only an owner can delete this organization')).toHaveCount(0)
      await saveDashboardFixesEvidence(page, testInfo, 'dashboard-inaccessible-page.png')
      await forbidden.getByRole('button', { name: 'Back', exact: true }).click()
      await expect(page).toHaveURL(new URL(`/dashboard/${tenant.slug}`, baseURL).href)
      await expect(page.getByTestId('today-title')).toBeVisible()

      await changeRole('member')
      const team = `/dashboard/${tenant.slug}/team`
      expect((await page.goto(team))?.status()).toBe(200)
      const otherMember = tenant.memberIds['user-e2e-demo-owner']!
      const otherRow = page.getByTestId(`catalog-${otherMember}`)
      await expect(otherRow).toBeVisible()
      await expect(otherRow.and(page.getByRole('link'))).toHaveCount(0)
      await saveDashboardFixesEvidence(page, testInfo, 'team-staff-directory-375.png')
      await page.getByTestId(`catalog-${memberId}`).click()
      await expect(page).toHaveURL(`${team}/${memberId}`)
    } finally {
      await changeRole('owner')
    }
  } finally {
    await owner.close()
    await release()
  }
})

for (const status of [500, 503]) test(`a failed dashboard first paint uses the Expo document failure at HTTP ${status} and retries the address`, async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize(EVIDENCE_PHONE)
  await page.emulateMedia({ colorScheme: 'light' })
  const path = `/dashboard/${tenant.slug}`
  const url = new URL(path, baseURL).href
  await page.route(url, async route => route.continue({ headers: {
    ...route.request().headers(), ...devLoginHeaders(), 'x-e2e-document-read-failure': String(status),
  } }), { times: 1 })
  const response = await page.goto(path)
  expect(response?.status()).toBe(status)
  expect(await response!.text()).not.toContain('E2E document read refused')
  await expect(page).toHaveURL(url)
  await expect(page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`)).toBeAttached()
  const failure = page.getByTestId('dashboard-first-paint-failure')
  await expect(failure.getByRole('heading')).toHaveText('Page could not be loaded')
  await saveDashboardFixesEvidence(page, testInfo, 'dashboard-first-paint-failure.png')
  const retried = page.waitForResponse(request => request.url() === url && request.request().isNavigationRequest())
  await failure.getByRole('button', { name: 'Try again' }).click()
  expect((await retried).status()).toBe(200)
  await expect(page.getByTestId('today-title')).toBeVisible()
})

test('a screen whose code did not download is reported and Try again loads it', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await open(page, `/dashboard/${tenant.slug}`)
  await expect(page.getByTestId('today-title')).toBeVisible()
  await page.route(/\/_expo\/static\/js\/web\/products-[a-f0-9]+\.js$/, route => route.abort('internetdisconnected'), { times: 1 })
  const report = page.waitForResponse(response => new URL(response.url()).pathname === BROWSER_ERROR_PATH)
  await page.getByRole('link', { name: 'Catalog', exact: true }).filter({ visible: true }).click()
  const failure = page.getByTestId('app-failure')
  await expect(failure.getByRole('heading')).toHaveText('Page could not be loaded')
  const recorded = await report
  expect(recorded.request().postDataJSON()).toMatchObject({ context: 'Expo Router error boundary', error_chain: [{ name: 'AsyncRequireError' }] })
  expect(recorded.status()).toBe(200)
  // A browser refresh here loads the page that failed, as Try again does.
  const products = new RegExp(`/dashboard/${tenant.slug}/products`)
  await expect(page).toHaveURL(products)
  await saveDashboardFixesEvidence(page, testInfo, 'screen-code-not-downloaded.png')
  await failure.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.locator('[id^="dashboard-panel-"]').first()).toBeVisible()
  await expect(failure).toHaveCount(0)
  await expect(page).toHaveURL(products)
  await saveDashboardFixesEvidence(page, testInfo, 'screen-code-retried.png')
})

test.describe(() => {
  let restore: (() => Promise<unknown>) | undefined
  let release: (() => Promise<void>) | undefined

  // Playwright gives teardown its own budget when the test body times out.
  test.afterEach(async () => { await restore?.() })
  test.afterEach(async () => { await release?.() })

  test('Insights displays an imported Airbnb review without adding D1 round trips', async ({ page, baseURL }, testInfo) => {
    test.setTimeout(90_000)
    const tenant = seededTenant('lodging')
    const home = tenant.products['cabin-63']!
    const day = addLocalDays(tenant.seedDay, -62)
    const filters = new URLSearchParams({ start_date: day, end_date: day })
    const path = '/insights/quality/overall-rating'
    const providerId = crypto.randomUUID()
    const id = `channex:${providerId}`
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
    const tour = quote(`tour-${providerId}`)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const read = async (expected: string) => {
      const samples = []
      for (let index = 0; index < 5; index++) {
        const response = await page.request.get(`/api/dashboard${path}?${new URLSearchParams({ org: tenant.slug, ...Object.fromEntries(filters) })}`)
        expect(response.status()).toBe(200)
        const document = insightsPageSchema.parse(await response.json())
        expect(document.metrics.find(metric => metric.key === 'reviews')?.display).toBe(expected)
        const headers = response.headers()
        expect(headers['x-d1-batch-count']).toBe('1')
        expect(headers['x-d1-round-trip-count']).toBe('1')
        const worker_ms = Number(headers['x-total-duration-ms']), d1_ms = Number(headers['x-d1-duration-ms'])
        expect(Number.isFinite(worker_ms) && Number.isFinite(d1_ms)).toBe(true)
        samples.push({ worker_ms, d1_ms })
      }
      return samples
    }
    const before = await read('0')
    release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const guest = await page.context().newPage()
    const reviewsPath = `/api/editor/organizations/${encodeURIComponent(tenant.organizationId)}/reviews`
    const organization = quote(tenant.organizationId)
    const publication = `organization_id = ${organization} AND product_id = ${quote(home.id)}`
    const [original] = await localSql(baseURL!, `SELECT quote(settings_json -> '$.show_airbnb_reviews') AS visibility,
      (SELECT published FROM product_publications WHERE ${publication}) AS published
      FROM organization WHERE id = ${organization};`)
    const { visibility: originalVisibility, published } = original!.results[0]!
    restore = () => localSql(baseURL!, `DELETE FROM reviews WHERE id = ${quote(id)} AND organization_id = ${organization};
      DELETE FROM products WHERE id = ${tour} AND organization_id = ${organization};
      UPDATE organization SET settings_json = CASE WHEN ${originalVisibility} IS NULL THEN json_remove(settings_json, '$.show_airbnb_reviews')
        ELSE json_set(settings_json, '$.show_airbnb_reviews', json(${originalVisibility})) END WHERE id = ${organization};
      UPDATE product_publications SET published = ${published} WHERE ${publication};`)
    // The importer is driven at the provider boundary in D1 tests. Here the
    // stored review isolates the actual Worker read and the phone rendering.
    await localSql(baseURL!, `UPDATE product_publications SET published = 1 WHERE ${publication};
      INSERT INTO reviews (id, organization_id, product_id, location_id, google_review_id, author_name, rating, content, source, status, original_review_date)
      SELECT ${quote(id)}, organization_id, product_id, location_id, ${quote(providerId)}, 'Sample Guest', 4,
        'The cabin was spotless and check-in was easy.', 'airbnb', 'pending', '${day}'
      FROM product_stay_configs WHERE organization_id = ${quote(tenant.organizationId)} AND product_id = ${quote(home.id)};
      INSERT INTO review_category_ratings (review_id, category, rating) VALUES (${quote(id)}, 'cleanliness', 4), (${quote(id)}, 'check_in', 4), (${quote(id)}, 'location', 5), (${quote(id)}, 'value', 4);`)
    // An imported review counts in Insights once it is shown on the site, as every rating the business sees does.
    await read('0')
    const reviewList = `/dashboard/${tenant.slug}/website/reviews`
    await page.setViewportSize({ ...EVIDENCE_PHONE, height: 820 })
    await guest.setViewportSize({ ...EVIDENCE_PHONE, height: 920 })
    const publicHome = `${seededSiteURL('lodging')}/stays/${home.slug}`
    const guestReview = guest.getByText('The cabin was spotless and check-in was easy.', { exact: true })
    const evidence = '.github/pr-evidence/insights-airbnb-parity'
    const visit = async () => expect((await openTenantPage(guest, publicHome, seededSiteHeaders('lodging')))?.status()).toBe(200)
    await visit()
    await expect(guestReview).toHaveCount(0)
    await guest.screenshot({ path: `${evidence}/airbnb-public-home-before-375.png`, fullPage: true })
    await open(page, reviewList)
    const visibility = page.getByRole('switch', { name: 'Show Airbnb reviews on your website' })
    await expect(visibility).toHaveAttribute('aria-checked', 'false')
    await expectDashboardFont(page.getByText('Show Airbnb reviews on your website', { exact: true }))
    await visibility.click()
    const toggled = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === reviewsPath)
    const reread = page.waitForResponse(response => {
      const url = new URL(response.url())
      return response.request().method() === 'GET' && url.pathname === '/api/dashboard/catalog'
        && url.searchParams.get('org') === tenant.slug && url.searchParams.get('leaf') === 'reviews'
    })
    await page.getByTestId('catalog-save').click()
    expect((await toggled).status()).toBe(200)
    const reviewsDocument = await reread
    expect(reviewsDocument.status()).toBe(200)
    const savedVisibility = catalogScreenDocumentSchema.parse(await reviewsDocument.json())
    expect(savedVisibility.fields.find(field => field.key === 'show_airbnb_reviews')?.value).toBe('true')
    await expect(visibility).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByText('Page could not be loaded')).toHaveCount(0)
    await captureWholePage(page, `${evidence}/airbnb-review-switch-375.png`)
    await visit()
    await expect(guestReview).toBeVisible()
    await guest.screenshot({ path: `${evidence}/airbnb-public-home-after-375.png`, fullPage: true })
    const after = await read('1')
    await writeFile(testInfo.outputPath('insights-airbnb-review-timing.json'), JSON.stringify({ before, after }, null, 2) + '\n')
    await page.setViewportSize({ ...EVIDENCE_PHONE, height: 1300 })
    await open(page, `/dashboard/${tenant.slug}${path}?${filters}`)
    await expect(page.getByTestId('insights-metric-five_star').getByText('0%', { exact: true })).toBeVisible()
    await expect(page.getByTestId('insights-metric-overall_rating')).toContainText('4.0')
    const averages = page.getByTestId('insights-category-averages')
    await expect(averages.getByRole('link', { name: /Cleanliness/ })).toContainText('4.0')
    await expect(averages.getByRole('link', { name: /Location/ })).toContainText('5.0')
    await expect(averages.getByRole('link', { name: /Value/ })).toContainText('4.0')
    const imported = page.getByTestId(`insights-review-${id}`)
    await expect(imported.getByText('Sample', { exact: true })).toBeVisible()
    await expect(imported.getByRole('img', { name: '4 out of 5 stars' })).toHaveText('★ 4')
    const text = imported.getByText('The cabin was spotless and check-in was easy.').first()
    await imported.getByRole('button', { name: 'Read more' }).click()
    await expect(imported.getByText(/Cleanliness 4/)).toBeVisible()
    await expect(text).toBeVisible()
    await text.scrollIntoViewIfNeeded()
    await expect(text).toBeInViewport()
    await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-imported-review-375.png')
    await expect(imported).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    // A business that books stays and experiences: each headline number names its kind.
    await localSql(baseURL!, `INSERT INTO products (id, kind, organization_id, name, slug, created_by, updated_by)
        SELECT ${tour}, 'experience', organization_id, 'Bay tour', 'bay-tour', created_by, updated_by FROM products WHERE id = ${quote(home.id)};
      INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, default_capacity, scheduling_mode, created_by, updated_by)
        SELECT id, organization_id, 'slot', 60, 4, 'business', created_by, updated_by FROM products WHERE id = ${tour};`)
    await open(page, `/dashboard/${tenant.slug}/insights?days=365`)
    for (const label of ['Nights booked', 'Experience bookings', 'Stay booking value', 'Experience booking income']) {
      await expect(page.getByText(label, { exact: true })).toBeVisible()
    }
    // The overview's ranges end on the day they are read: three seeded stays have arrived on the seed's day, five the day after.
    for (const amount of [['฿31,300', '฿2,845.45'], ['฿49,600', '฿2,917.65']][daysSinceSeed(tenant)]!) await expect(page.getByText(amount, { exact: true })).toBeVisible()
    await expect(page.getByTestId('insights-rating-counts')).toHaveText(/^Ratings3\s*5 stars★★★★★2\s*Below 5 stars★★★★★$/)
    const ranges = (await page.getByRole('tablist', { name: 'Performance date range' }).boundingBox())!
    expect(ranges.x + ranges.width).toBeLessThanOrEqual(EVIDENCE_PHONE.width - 16)
    await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-overview-375.png')
    // A review opened from Recent issues, and the same address opened directly, shows that review marked and on screen.
    await page.setViewportSize(EVIDENCE_PHONE)
    await open(page, `/dashboard/${tenant.slug}/insights?days=365`)
    await page.getByRole('link', { name: 'View recent issues' }).click()
    // Performance opens its recent issues on their own address, which goes back to it.
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/insights/recent-issues` && url.searchParams.get('days') === '365')
    await page.reload()
    await expect(page.getByTestId('insights-recent-issues')).toContainText('Sample')
    await captureWholePage(page, testInfo.outputPath('menu-parity-recent-issues-375.png'))
    await page.getByRole('link', { name: /Sample ·/ }).click()
    const named = async () => {
      await expect(page).toHaveURL(url => url.searchParams.get('review') === id)
      await expect(imported).toHaveCSS('background-color', 'rgb(247, 247, 247)')
      await expect(imported.getByRole('img', { name: '4 out of 5 stars' })).toBeInViewport({ ratio: 1 })
    }
    await named()
    await page.reload()
    await named()
    await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-named-review-375.png')
    const dateRange = page.getByTestId('insights-date-range-pill')
    const dateFilters = page.getByRole('group', { name: 'Performance date range', exact: true })
    const filtered = new URL(page.url())
    await dateRange.click()
    await dateFilters.getByRole('button', { name: 'End date', exact: true }).click()
    let month = `${filtered.searchParams.get('end_date')!.slice(0, 7)}-01`
    while (month > day) {
      const previous = addLocalDays(month, -1)
      const label = formatCalendarDate(previous, 'en-US', { month: 'long', year: 'numeric' })
      await page.getByRole('button', { name: label, exact: true }).click()
      month = `${previous.slice(0, 7)}-01`
    }
    await page.getByTestId(`date-${day}`).click()
    await dateFilters.getByRole('button', { name: 'Apply', exact: true }).click()
    filtered.searchParams.set('end_date', day)
    filtered.searchParams.delete('review')
    await expect(page).toHaveURL(filtered.href)
    await expect(imported).toBeVisible()
    await imported.scrollIntoViewIfNeeded()
    await expect(imported).toBeInViewport({ ratio: 1 })
    await expect(imported).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await page.goBack()
    await named()
    await expect(imported).toBeInViewport({ ratio: 1 })

    await dateRange.click()
    const today = localDateAt(new Date(), tenant.timezone)
    const startDate = addLocalDays(today, -29)
    const defaultRange = [startDate, today]
      .map(date => formatCalendarDate(date, 'en-US', { month: 'short', day: 'numeric' })).join(' → ')
    await dateFilters.getByRole('button', { name: 'Reset', exact: true }).click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}${path}?days=365`)
    await expect(dateRange).toBeVisible()
    await expect(dateRange).toHaveText(defaultRange)
    await expect(imported).toHaveCount(0)
    const defaultPeriod = new URLSearchParams({ org: tenant.slug, start_date: startDate, end_date: today })
    const periodResponse = await page.request.get(`/api/dashboard${path}?${defaultPeriod}`)
    expect(periodResponse.status()).toBe(200)
    const { metrics, list } = insightsPageSchema.parse(await periodResponse.json())
    const reviewMetric = metrics.find(metric => metric.key === 'reviews')
    if (!reviewMetric || list?.kind !== 'reviews') throw new Error('The default Insights period has no review metric or list')
    await expect(page.getByTestId('insights-metric-reviews').getByText(reviewMetric.display, { exact: true })).toBeVisible()
    const reviews = page.getByTestId('insights-reviews')
    await expect(reviews).toBeVisible()
    const showAll = reviews.getByRole('button', { name: list.show_all, exact: true })
    if (await showAll.isVisible()) await showAll.click()
    await expect(reviews.getByTestId(/^insights-review-/)).toHaveCount(list.reviews.length)
    for (const review of list.reviews) await expect(reviews.getByTestId(`insights-review-${review.id}`)).toBeVisible()
    await page.goBack()
    await named()
    await expect(imported).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ ...EVIDENCE_PHONE, height: 1300 })
    await open(page, `/dashboard/${tenant.slug}${path}?${filters}`)
    await expect(averages.getByRole('link', { name: /Location/ })).toContainText('5.0')
    await expect(averages.getByRole('link', { name: /Value/ })).toContainText('4.0')

    await open(page, `${reviewList}/${encodeURIComponent(id)}`)
    const reviewDialog = page.getByRole('dialog', { name: 'Review from Sample Guest' })
    await expect(reviewDialog.getByText('Shown on your site.', { exact: true })).toBeVisible()
    await expect(reviewDialog.getByText('Hidden from your site.', { exact: true })).toBeVisible()
    await expect(reviewDialog.getByTestId('catalog-save')).toBeDisabled()
    await reviewDialog.getByRole('radio', { name: /Draft/ }).click()
    const hidden = page.waitForResponse(response => response.request().method() === 'PATCH'
      && new URL(response.url()).pathname === `${reviewsPath}/${encodeURIComponent(id)}`)
    await reviewDialog.getByTestId('catalog-save').click()
    expect((await hidden).status()).toBe(200)
    const hiddenReview = await page.request.get(reviewsPath)
    expect(hiddenReview.status()).toBe(200)
    expect(((await hiddenReview.json()) as { reviews: Array<{ id: string; status: string }> }).reviews.find(review => review.id === id)?.status).toBe('rejected')
    await open(page, `${reviewList}/${encodeURIComponent(id)}`)
    await reviewDialog.getByRole('radio', { name: /Published/ }).click()
    await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/airbnb-review-visibility-375.png')
    const moderationPath = reviewsPath
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH'
      && new URL(response.url()).pathname === `${moderationPath}/${encodeURIComponent(id)}`)
    await reviewDialog.getByTestId('catalog-save').click()
    expect((await saved).status()).toBe(200)
    await expect.poll(async () => {
      const response = await page.request.get(moderationPath)
      expect(response.status()).toBe(200)
      const result = await response.json() as { reviews: Array<{ id: string; status: string }> }
      return result.reviews.find(review => review.id === id)?.status
    }).toBe('approved')
    const reset = await page.request.patch(reviewsPath, { data: { show_airbnb_reviews: false } })
    expect(reset.status()).toBe(200)
  })
})

test('Insights compares the current and previous periods on a phone', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize(EVIDENCE_PHONE)
  await open(page, `/dashboard/${tenant.slug}/insights/quality/overall-rating`)
  const averages = page.getByTestId('insights-category-averages')
  await expect(averages.getByRole('link')).toHaveCount(2)
  await expect(averages.getByRole('link').nth(0)).toContainText('Cleanliness')
  await expect(averages.getByRole('link').nth(0).getByText('3.5', { exact: true })).toBeVisible()
  await expect(averages.getByRole('link').nth(1)).toContainText('Accuracy')
  await expect(averages.getByRole('link').nth(1).getByText('5.0', { exact: true })).toBeVisible()
  // Each home's 5-star share and its change from the 30 days before.
  for (const [home, change, rate] of [['cabin-01', '-100.0 points', '0%'], ['cabin-02', '0.0 points', '100%']] as const) {
    const row = page.getByTestId(`insights-offering-${tenant.products[home]!.id}`)
    await expect(row.getByText(change, { exact: true })).toBeVisible()
    expect((await row.getByText(change, { exact: true }).boundingBox())!.height).toBeLessThan(24)
    await expect(row.getByText(rate, { exact: true })).toBeVisible()
  }
  const unrated = page.getByTestId(`insights-offering-${tenant.products['cabin-03']!.id}`)
  await expect(unrated.getByText('—', { exact: true })).toHaveCount(2)
  await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-overall-375.png')
  // The change keeps to one line in the languages that spell its unit out.
  for (const value of ['de', 'fr', 'it', 'vi', 'th', 'es']) {
    await page.context().addCookies([{ name: 'blawby-language', value, url: baseURL! }])
    await page.reload()
    const change = page.getByTestId(`insights-offering-${tenant.products['cabin-01']!.id}`).getByText(/^-100/)
    await expect(change).toBeVisible()
    expect((await change.boundingBox())!.height, value).toBeLessThan(24)
  }
  await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-overall-es-375.png')
  await page.context().clearCookies({ name: 'blawby-language' })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.reload()
  await expect(unrated).toBeVisible()
  await captureWholePage(page, '.github/pr-evidence/insights-filters-compare/overall-1280.png')
  // Reviews are counted every week, so their line runs through all of them.
  await page.getByTestId('insights-metric-reviews').click()
  await expect(page.getByTestId('insights-chart').locator('polyline')).toHaveCount(2)
  await captureWholePage(page, '.github/pr-evidence/insights-filters-compare/overall-reviews-1280.png')
  await page.setViewportSize(EVIDENCE_PHONE)
  await open(page, `/dashboard/${tenant.slug}/insights/quality/overall-rating`)

  // The glyph opens the page list; its name is not drawn.
  await expect(page.getByText('Insights pages', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('insights-pages')).toHaveCount(0)
  await page.getByRole('button', { name: 'Insights pages' }).click()
  await expect(page.getByTestId('insights-pages')).toBeVisible()

  // A headline number opens its page with that number charted; choosing another replaces it, so Back leaves the page.
  const charted = page.getByTestId('insights-chart').getByRole('heading')
  await open(page, `/dashboard/${tenant.slug}/insights`)
  await page.getByRole('link', { name: /Nights booked$/ }).click()
  await expect(page).toHaveURL(url => url.pathname.endsWith('/insights/rates/occupancy-rate') && url.searchParams.get('metric') === 'nights_booked')
  await expect(charted).toHaveText('Nights booked')
  await page.getByTestId('insights-metric-nights_blocked').click()
  await expect(page).toHaveURL(url => url.searchParams.get('metric') === 'nights_blocked')
  await expect(charted).toHaveText('Nights blocked')
  await page.goBack()
  await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/insights`)

  // A page opened by its own link goes Back to Insights over the same days, and Insights to the Menu.
  for (const viewport of [EVIDENCE_PHONE, { ...WIDE, width: 1280 }]) {
    await page.setViewportSize(viewport)
    await open(page, `/dashboard/${tenant.slug}/insights/quality/overall-rating?days=30`)
    const back = page.getByTestId('dashboard-navbar-back').filter({ visible: true })
    await back.click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}/insights?days=30`)
    await expect(page.getByRole('tab', { name: '30 days' })).toHaveAttribute('aria-selected', 'true')
    await page.screenshot({ path: testInfo.outputPath(`insights-back-${viewport.width}.png`) })
    await back.click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}/menu`)
  }
  await page.setViewportSize(EVIDENCE_PHONE)

  await open(page, `/dashboard/${tenant.slug}/insights/quality/overall-rating`)
  await averages.getByRole('link', { name: /Cleanliness/ }).click()
  await expect(page).toHaveURL(/\/insights\/quality\/cleanliness$/)
  await expect(page.getByTestId('insights-metric-cleanliness')).toContainText('3.5')
  await expect(page.getByTestId('insights-metric-ratings')).toContainText('2')
  await expect(page.getByTestId('insights-chart')).toBeVisible()
  await expect(page.getByTestId('insights-metric-five_star')).toContainText('50%')
  await expect(page.getByTestId('insights-change')).toHaveText('“5-star cleanliness ratings” went down 50.0 points compared to the previous 30 days.')
  // Under four weeks a chart has a point a day: two rated days in each period, a line for each.
  const today = tenant.seedDay
  await open(page, `/dashboard/${tenant.slug}/insights/quality/cleanliness?${new URLSearchParams({ start_date: addLocalDays(today, -26), end_date: today })}`)
  await expect(page.getByTestId('insights-period-legend').locator('> *')).toHaveCount(2)
  await expect(page.getByTestId('insights-chart').locator('polyline')).toHaveCount(2)
  await expect(page.getByTestId('insights-chart').locator('polyline[stroke-dasharray]')).toHaveCount(1)
  const reviews = page.getByTestId('insights-reviews')
  const cards = reviews.getByTestId(/^insights-review-/)
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0).getByText('Guest', { exact: true })).toBeVisible()
  await expect(cards.nth(0).getByText('★ 2', { exact: true })).toBeVisible()
  await expect(cards.nth(1).getByText('★ 5', { exact: true })).toBeVisible()
  await expect(reviews.getByText('The floors needed another pass.').first()).toBeVisible()
  await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-cleanliness-375.png')

  const range = new URLSearchParams({ start_date: addLocalDays(today, -20), end_date: addLocalDays(today, -18) })
  await open(page, `/dashboard/${tenant.slug}/insights/quality/cleanliness?${range}`)
  await expect(page.getByTestId('insights-metric-cleanliness')).toContainText('—')
  await expect(page.getByTestId('insights-date-range-pill')).toBeVisible()
  await expect(page.getByTestId('insights-chart')).toBeVisible()
  await expect(page.getByTestId('insights-reviews').getByText('No Cleanliness ratings in this period.', { exact: true })).toBeVisible()
  await expect(page.getByTestId('insights-chart').getByText('Ratings for this period will show here once a review comes in.', { exact: true })).toBeVisible()
  await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-empty-375.png')

  const lastYear = new URLSearchParams({ start_date: addLocalDays(today, -400), end_date: addLocalDays(today, -398) })
  await open(page, `/dashboard/${tenant.slug}/insights/rates/occupancy-rate?${lastYear}`)
  const unbooked = page.getByTestId('insights-chart').getByText('Occupancy rate for this period will show here once a night is booked.', { exact: true })
  await expect(unbooked).toBeVisible()
  await expect(page.getByTestId('insights-chart').locator('polyline')).toHaveCount(0)
  await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-occupancy-empty-375.png')

  await open(page, `/dashboard/${tenant.slug}/insights/rates/occupancy-rate`)
  await expect(unbooked).toHaveCount(0)
  await expect(page.getByTestId('insights-metric-nights_unbooked')).toContainText('Unbooked nights')
  // What is under a home's name keeps to one line.
  const booked = page.getByTestId(`insights-offering-${tenant.products['cabin-01']!.id}`).getByText(/^Nights booked · /)
  expect((await booked.boundingBox())!.height).toBeLessThan(24)
  // From four weeks up a point is a week from Monday, the first cut to the range.
  const points = (days: number, end = today) => days < 28 ? days : Array.from({ length: days }, (_, back) => addLocalDays(end, -back))
    .filter((date, back) => back === days - 1 || new Date(`${date}T00:00:00Z`).getUTCDay() === 1).length
  // The page was opened without dates, so its thirty days end on the day it is read.
  await expect(page.getByTestId('insights-chart-days').getByRole('button')).toHaveCount(points(30, addLocalDays(today, daysSinceSeed(tenant))))
  await expect(page.getByTestId('insights-period-legend').locator('> *')).toHaveCount(2)
  // Every range is the same chart: one line through every point of the period, dotted for the earlier one.
  for (const days of [7, 30, 365]) {
    await open(page, `/dashboard/${tenant.slug}/insights/rates/occupancy-rate?${new URLSearchParams({ start_date: addLocalDays(today, 1 - days), end_date: today })}`)
    const line = page.getByTestId('insights-chart').locator('polyline:not([stroke-dasharray])')
    await expect(line).toHaveCount(1)
    expect(await line.evaluate(element => (element as SVGPolylineElement).points.numberOfItems)).toBe(points(days))
    await expect(page.getByTestId('insights-chart').locator('polyline[stroke-dasharray]')).toHaveCount(1)
    await captureWholePage(page, `.github/pr-evidence/insights-airbnb-parity/insights-occupancy-${days}-days-375.png`)
  }

  // A business that takes tables and classes at two locations chooses what a page reads from its first chip.
  const restaurant = seededTenant('restaurant')
  const branch = restaurant.locations['west-village']!
  await loginAs(page.request, baseURL!, undefined, restaurant.organizationId)
  await open(page, `/dashboard/${restaurant.slug}/insights/rates/bookings`)
  await page.getByTestId('insights-offering-pill').click()
  await page.getByRole('link', { name: branch.title, exact: true }).click()
  await expect(page).toHaveURL(url => url.searchParams.get('location_id') === branch.id)
  await page.reload()
  await page.getByTestId('insights-offering-pill').filter({ hasText: branch.title }).click()
  await captureWholePage(page, '.github/pr-evidence/insights-airbnb-parity/insights-bookings-offerings-375.png')
})

test('Insights restores a comparison and listing scope from the URL', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize({ ...EVIDENCE_PHONE, height: 980 })
  await page.emulateMedia({ colorScheme: 'light' })
  const today = tenant.seedDay
  const range = new URLSearchParams({ start_date: today, end_date: addLocalDays(today, 2) })
  await open(page, `/dashboard/${tenant.slug}/insights/rates/occupancy-rate?${range}`)

  const compare = page.getByRole('combobox', { name: 'Compare' })
  await compare.click()
  await page.getByRole('option', { name: 'Same period last year' }).click()
  await expect(page).toHaveURL(/compare=last_year/)
  const listing = page.getByRole('link', { name: 'Rooms and beds' })
  await listing.click()
  const picker = page.getByRole('dialog', { name: 'Rooms and beds' })
  await picker.getByRole('link', { name: 'Bedrooms: 2', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running').length)).toBe(0)
  await page.screenshot({ path: '.github/pr-evidence/insights-filters-compare/occupancy-picker-375.png' })
  await picker.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/bedrooms=%5B%222%22%5D/)
  await page.reload()
  await expect(compare).toHaveText('Same period last year')
  await expect(page.getByRole('link', { name: 'Rooms and beds (1)', exact: true })).toBeVisible()
  // Only Cabin 01 has two bedrooms. Its seeded reservation covers all three selected nights.
  await expect(page.getByTestId('insights-metric-nights_booked').getByText('3 nights', { exact: true })).toBeVisible()

  const legend = page.getByTestId('insights-period-legend').locator('> *')
  const year = (date: string) => formatCalendarDate(date, 'en', { month: 'short', day: 'numeric', year: 'numeric' })
  await expect(legend.first()).toHaveText(`${year(today)} – ${year(addLocalDays(today, 2))}`)
  await expect(legend.last()).toHaveText(new RegExp(`^${year(lastYearBoundary(today))} – `))

  const plot = page.getByTestId('insights-chart').locator('svg:has(polyline)')
  await plot.waitFor({ state: 'visible' })
  await page.evaluate(() => document.fonts.ready.then(() => true))
  await expectDashboardFont(compare.getByText('Same period last year', { exact: true }), '400')
  await expectDashboardFont(page.getByText('Rooms and beds (1)', { exact: true }), '600')
  await captureWholePage(page, '.github/pr-evidence/insights-filters-compare/occupancy-375.png')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.reload()
  await plot.waitFor({ state: 'visible' })
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const fontSamples = {
    title: page.locator('[aria-level="1"][tabindex="-1"]').and(page.getByRole('heading', { name: 'Occupancy rate', exact: true })),
    sidebar: page.getByTestId('insights-page-rates-occupancy-rate').getByText('Occupancy rate', { exact: true }),
    headline: page.getByTestId('insights-metric-nights_booked').getByText('3 nights', { exact: true }),
    chip: page.getByText('Rooms and beds (1)', { exact: true }),
    compare: compare.getByText('Same period last year', { exact: true }),
  }
  for (const [label, target] of Object.entries(fontSamples)) {
    await expectDashboardFont(target, label === 'compare' ? '400' : '600')
  }
  await captureWholePage(page, '.github/pr-evidence/insights-filters-compare/occupancy-1280.png')
})

test('Today renders daily cleaning assignments from the workspace document', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-03']!
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const call = async <T>(toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', organizationId: tenant.organizationId,
      toolName, args: { organization_id: tenant.organizationId, ...args } })
    expect(response.status()).toBe(200)
    return mcpData<T>(await response.json())
  }
  const today = localDateAt(new Date(), tenant.timezone)
  let stay: { booking_id: string; version: number } | undefined
  let previous: boolean | undefined
  try {
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const { team } = await call<{ team: { host: { name: string }; offer_cleans_on_decline: boolean } }>('get_home_team', { product_id: home.id })
    previous = team.offer_cleans_on_decline
    await call('update_home_team', { product_id: home.id, cleaning: { offer_cleans_on_decline: true } })
    stay = await call('create_product_booking', { product_id: home.id, check_in_date: addLocalDays(today, -1), check_out_date: today,
      guest_name: 'Taylor Day', adults: 1, total_minor: 230_000, idempotency_key: `daily-cleaning-${today}` })
    const sheet = page.getByTestId('notification-offer')
    await page.addLocatorHandler(sheet, () => sheet.getByTestId('notification-dismiss').click())
    await page.setViewportSize(WIDE)
    await open(page, `/dashboard/${tenant.slug}`)
    const cleaning = page.getByTestId('cleaning-assignments')
    await expect(cleaning.getByRole('heading', { name: 'Cleaning', exact: true })).toBeVisible()
    await expect(cleaning.getByText(team.host.name, { exact: true })).toBeVisible()
    await expect(cleaning.getByText('Cabin 03', { exact: true })).toBeVisible()
    await cleaning.screenshot({ path: testInfo.outputPath('today-cleaning-assignments.png') })
  } finally {
    try {
      if (stay) await call('cancel_product_booking', { booking_id: stay.booking_id, version: stay.version, idempotency_key: `cancel-daily-cleaning-${today}` })
      if (previous !== undefined) await call('update_home_team', { product_id: home.id, cleaning: { offer_cleans_on_decline: previous } })
    } finally { await release() }
  }
})

test('Today hydrates its agenda and retains the task draft when a background read fails', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  // Keep the connection alive, but isolate focus-triggered reads from writes in parallel tests.
  await page.routeWebSocket(url => url.pathname === '/api/dashboard/guest-inbox/socket', socket => {
    socket.connectToServer().onMessage(message => {
      if (message === 'pong') socket.send(message)
    })
  })
  const sheet = page.getByTestId('notification-offer')
  await page.addLocatorHandler(sheet, () => sheet.getByTestId('notification-dismiss').click())
  const initialReads: string[] = []
  const watchInitialRead = (request: import('@playwright/test').Request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/dashboard/context' || path === '/api/dashboard/today') initialReads.push(path)
  }
  page.on('request', watchInitialRead)
  const document = await page.goto(`/dashboard/${tenant.slug}`)
  expect(document?.status()).toBe(200)
  expect(await document?.text()).toContain('id="dashboard-payload"')
  const title = page.getByTestId('today-title')
  const drawnTitle = await title.elementHandle()
  expect(initialReads).toEqual([])
  page.off('request', watchInitialRead)
  const add = page.getByTestId('today-add')
  await add.click()
  const option = page.getByRole('menuitem', { name: 'Add task', exact: true })
  await option.focus()
  await option.press('Escape')
  await expect(option).toHaveCount(0)
  await expect(add).toBeFocused()
  expect(await title.evaluate((current, original) => current === original, drawnTitle)).toBe(true)
  await add.press('Enter')
  await option.click()
  const description = page.getByLabel(/^What needs doing/)
  await description.fill('Keep this unsaved task')
  const reportedRead = (status: number) => page.waitForResponse(response => {
    if (new URL(response.url()).pathname !== BROWSER_ERROR_PATH) return false
    const report: ExpoErrorReport = response.request().postDataJSON()
    return report.context === 'Dashboard background refresh' &&
      report.error_chain.some(error => error.status === status && error.request_path === '/api/dashboard/today')
  })
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ status: 503, json: { message: 'Agenda unavailable' } }), { times: 1 })
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/today' && response.status() === 503)
  const reportedRefresh = reportedRead(503)
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
  await refresh
  expect((await reportedRefresh).status()).toBe(200)
  await expect(page.getByText('Agenda unavailable', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  expect(await title.evaluate((current, original) => current === original, drawnTitle)).toBe(true)
  await expect(description).toHaveValue('Keep this unsaved task')
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ status: 429, body: 'Gateway throttling diagnostic' }), { times: 1 })
  const throttled = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/today' && response.status() === 429)
  const reportedThrottle = reportedRead(429)
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
  await throttled
  expect((await reportedThrottle).status()).toBe(200)
  await expect(page.getByText('Page could not be loaded', { exact: true })).toBeVisible()
  await expect(page.getByText('Gateway throttling diagnostic', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  await expect(description).toHaveValue('Keep this unsaved task')
  const task = page.getByRole('dialog', { name: 'Add a task', exact: true })
  await task.screenshot({ path: testInfo.outputPath('today-draft-after-failed-refresh.png') })
  const save = task.getByTestId('catalog-save')
  await page.route(url => url.pathname === taskCollectionPath(tenant.organizationId), route => {
    if (route.request().method() !== 'POST') return route.continue()
    return route.fulfill({ status: 503, json: { message: 'Task write diagnostic', field: 'title' } })
  })
  const reportedWrite = page.waitForResponse(response =>
    new URL(response.url()).pathname === BROWSER_ERROR_PATH && response.request().postDataJSON().context === 'Dashboard write')
  await save.click()
  await expect(task.getByRole('alert')).toHaveText('That didn’t save. Try again.')
  expect((await reportedWrite).status()).toBe(200)
  await expect(description).toHaveValue('Keep this unsaved task')
  await expect(save).toBeEnabled()
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ status: 403, json: { message: 'Workspace access ended', data: { code: 'ORGANIZATION_NOT_FOUND' } } }), { times: 1 })
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
  await expect(page.getByTestId('dashboard-not-found').getByRole('heading')).toHaveText('Page not found')
  await expect(page.getByText('Workspace access ended', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
  await expect(description).toHaveCount(0)
  await expect(title).toHaveCount(0)
})

/** The platform faces Chromium drew the first text inside `target` with, as its renderer reports them. */
async function drawnFonts(page: Page, target: Locator) {
  await target.evaluate(node => {
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, { acceptNode: candidate => candidate.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP }).nextNode()
    if (!text?.parentElement) throw new Error('The element draws no text')
    text.parentElement.setAttribute('data-drawn-fonts', '')
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-drawn-fonts]' })
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    return fonts.map(({ familyName, isCustomFont }) => ({ familyName, isCustomFont }))
  } finally {
    await page.locator('[data-drawn-fonts]').evaluateAll(nodes => nodes.forEach(node => node.removeAttribute('data-drawn-fonts')))
    await cdp.detach()
  }
}

test('Today draws while its fonts download on a first visit and then draws in them', async ({ browser, baseURL }) => {
  const tenant = seededTenant('lodging')
  for (const viewport of [PHONE, WIDE]) {
    // A new context has an empty HTTP cache, as a first visit does.
    const context = await browser.newContext({ viewport })
    const page = await context.newPage()
    try {
      await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
      const download = Promise.withResolvers<undefined>()
      let requestedFont = false
      await page.route('**/*.woff2', async route => {
        requestedFont = true
        await download.promise
        await route.continue()
      })
      const title = page.getByTestId('today-title')
      const chip = page.getByTestId('today-range-upcoming')
      try {
        await page.goto(`/dashboard/${tenant.slug}`, { waitUntil: 'domcontentloaded' })
        await expect(title).toBeVisible()
        await expect(page.getByTestId('today-schedule').or(page.getByTestId('today-website')).or(page.getByTestId('today-empty')).first()).toBeVisible()
        await expect(chip).toBeVisible()
        await expect.poll(() => requestedFont).toBe(true)
        expect(await page.evaluate(() => document.fonts.status)).toBe('loading')
        // page.screenshot waits for document.fonts.ready, which the held downloads never reach; the renderer's own capture does not wait.
        const cdp = await context.newCDPSession(page)
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        await cdp.detach()
        await mkdir('.github/pr-evidence/today-cold-fonts', { recursive: true })
        await writeFile(`.github/pr-evidence/today-cold-fonts/today-${viewport.width}-downloading.png`, Buffer.from(data, 'base64'))
      } finally {
        download.resolve(undefined)
        await page.unrouteAll({ behavior: 'wait' })
      }
      // Past the font's block period the page keeps drawing; once the faces arrive its text is drawn in them, not in the browser's fallback.
      await expect.poll(() => drawnFonts(page, chip)).toEqual([{ familyName: expect.stringMatching(/^Poppins/), isCustomFont: true }])
      await expect.poll(() => drawnFonts(page, title)).toEqual([expect.objectContaining({ isCustomFont: true })])
      await page.screenshot({ path: `.github/pr-evidence/today-cold-fonts/today-${viewport.width}-loaded.png` })
    } finally {
      await context.close()
    }
  }
})

test('Today that cannot draw fails in its pane, with the tabs, Try again and Back', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const path = `/dashboard/${tenant.slug}?range=upcoming`
  await page.route(new URL(path, baseURL!).href, async route => {
    const response = await route.fetch()
    const html = await response.text()
    const carried = /(<script type="application\/json" id="dashboard-payload">)(.*?)(<\/script>)/s
    const match = html.match(carried)
    expect(match).toBeTruthy()
    const payload = JSON.parse(match![2]!) as { paint: { documents: Record<string, { screen: { layout: unknown } }> } }
    const document = Object.entries(payload.paint.documents).find(([endpoint]) => endpoint.startsWith('/api/dashboard/today?'))
    expect(document).toBeTruthy()
    document![1].screen.layout = null
    await route.fulfill({ response, body: html.replace(carried, (_match, start, _json, end) =>
      start + JSON.stringify(payload).replaceAll('<', '\\u003c') + end) })
  })
  await page.goto(path)
  const failure = page.getByTestId('dashboard-screen-failure')
  await expect(failure.getByRole('heading')).toHaveText('Page could not be loaded')
  await expect(failure.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
  await expect(failure.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Calendar', exact: true })).toBeVisible()
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  await expect(page.getByTestId('today-title')).toHaveCount(0)
  // The failure was the upcoming agenda's: the Today tab's address draws its own.
  await page.getByTestId('dashboard-nav').getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page).toHaveURL(new URL(`/dashboard/${tenant.slug}`, baseURL!).href)
  await expect(page.getByTestId('today-title')).toBeVisible()
  await expect(failure).toHaveCount(0)
  await page.getByRole('link', { name: 'Calendar', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/${tenant.slug}/calendar`))
})

/** Opens Today with its document left out of the page, so the screen's own first read is the one the route answers. */
async function openTodayUnread(page: Page, baseURL: string, slug: string, answer: { status: number; json: unknown }) {
  const path = `/dashboard/${slug}`
  await page.route(new URL(path, baseURL).href, async route => {
    const response = await route.fetch()
    const html = await response.text()
    const carried = /(<script type="application\/json" id="dashboard-payload">)(.*?)(<\/script>)/s
    const match = html.match(carried)
    expect(match).toBeTruthy()
    const payload = JSON.parse(match![2]!) as { paint: { documents: Record<string, unknown> } }
    const documents = Object.entries(payload.paint.documents)
    const kept = documents.filter(([endpoint]) => !endpoint.startsWith('/api/dashboard/today?'))
    expect(documents.length - kept.length).toBe(1)
    payload.paint.documents = Object.fromEntries(kept)
    await route.fulfill({ response, body: html.replace(carried, (_match, start, _json, end) =>
      start + JSON.stringify(payload).replaceAll('<', '\\u003c') + end) })
  }, { times: 1 })
  await page.route('**/api/dashboard/today?**', route => route.fulfill(answer), { times: 1 })
  const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/today' && response.status() === answer.status)
  const reported = page.waitForResponse(response =>
    new URL(response.url()).pathname === BROWSER_ERROR_PATH && response.request().postDataJSON().context === 'Dashboard background refresh')
  await page.goto(path)
  await read
  expect((await reported).status()).toBe(200)
}

test('a first read answered 404 shows not found with the way to the reader\'s businesses and no Try again', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await openTodayUnread(page, baseURL!, tenant.slug, { status: 404, json: { message: 'Agenda diagnostic 404' } })
  const notFound = page.getByTestId('dashboard-not-found')
  await expect(notFound.getByRole('heading')).toHaveText('Page not found')
  await expect(page.getByText('Agenda diagnostic 404')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  // Today is its own way back, so the refused Today offers the reader's businesses rather than a Back that stays on it.
  await expect(notFound.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
  await notFound.getByRole('button', { name: 'Your businesses', exact: true }).click()
  await expect(page).toHaveURL(new URL('/dashboard/select-organization', baseURL!).href)
})

test('a route-level refused read clears when a valid address opens', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await openTodayUnread(page, baseURL!, tenant.slug, { status: 404, json: { message: 'Workspace unavailable', data: { code: 'ORGANIZATION_NOT_FOUND' } } })
  const refused = page.getByTestId('dashboard-not-found')
  await refused.getByRole('button', { name: 'Your businesses', exact: true }).click()
  await expect(page).toHaveURL(new URL('/dashboard/select-organization', baseURL!).href)
  await expect(page.getByRole('heading', { name: 'Your businesses', exact: true })).toBeVisible()
  await expect(page.getByText(tenant.name, { exact: true })).toBeVisible()
  await expect(refused).toHaveCount(0)
})

test('a refused pane draws the next address its tab opens', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await open(page, `/dashboard/${tenant.slug}?range=upcoming`)
  await expect(page.getByTestId('today-title')).toBeVisible()
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ status: 404, json: { message: 'Agenda diagnostic 404' } }), { times: 1 })
  const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/today' && response.status() === 404)
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
  await read
  const notFound = page.getByTestId('dashboard-not-found')
  await expect(notFound.getByRole('heading')).toHaveText('Page not found')
  await expect(page.getByTestId('today-title')).toHaveCount(0)
  await saveDashboardFixesEvidence(page, testInfo, 'dashboard-pane-refused.png')
  await page.getByTestId('dashboard-nav').getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page).toHaveURL(new URL(`/dashboard/${tenant.slug}`, baseURL!).href)
  await expect(page.getByTestId('today-title')).toBeVisible()
  await expect(notFound).toHaveCount(0)
  await saveDashboardFixesEvidence(page, testInfo, 'dashboard-refusal-cleared.png')
})

test('a first read answered 500 says the catalog sentence with Try again and no server text', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await openTodayUnread(page, baseURL!, tenant.slug, { status: 500, json: { message: 'Agenda diagnostic 500', data: { code: 'AGENDA_DIAGNOSTIC' } } })
  await expect(page.getByText('Page could not be loaded', { exact: true })).toBeVisible()
  await expect(page.getByText(/Agenda diagnostic 500|AGENDA_DIAGNOSTIC|\b500\b/)).toHaveCount(0)
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByTestId('today-title')).toBeVisible()
})

test('cold start shows the offline screen and Retry reaches the not-found page', async ({ page, baseURL }, testInfo) => {
  await loginAs(page.request, baseURL!)
  const session = '**/api/auth/get-session?**'
  await page.route(session, route => route.abort('internetdisconnected'))
  const response = await page.goto('/dashboard/account/unknown-screen')
  expect(response?.status()).toBe(404)
  const offline = page.getByTestId('dashboard-offline-state')
  await expect(offline.getByRole('heading')).toHaveText('No internet connection')
  await expect(offline).toContainText('It reconnects as soon as you’re back online.')
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('offline-cold-start.png') })
  await page.unroute(session)
  await offline.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByTestId('dashboard-not-found').getByRole('heading')).toHaveText('Page not found')
})

test('a screen that cannot draw reports the defect in its pane and Try again remounts Today', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  await open(page, `/dashboard/${tenant.slug}`)
  const title = page.getByTestId('today-title')
  const previous = await title.elementHandle()
  expect(previous).not.toBeNull()
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ json: { document: 'diagnostic-only' } }), { times: 1 })
  const reportIds: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === BROWSER_ERROR_PATH) reportIds.push(request.postDataJSON().event_id)
  })
  const report = page.waitForResponse(response => new URL(response.url()).pathname === BROWSER_ERROR_PATH)
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
  const failure = page.getByTestId('dashboard-screen-failure')
  await expect(failure.getByRole('heading')).toHaveText('Page could not be loaded')
  await expect(failure.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
  await expect(failure).not.toContainText(/invalid|diagnostic-only|ZodError/i)
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  const recorded = await report
  expect(recorded.request().postDataJSON()).toMatchObject({
    source: 'app_error', platform: 'web', app_version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    page_path: '/dashboard', context: 'Dashboard screen',
    error_chain: [{ name: '$ZodError', message: '' }],
  })
  expect(await recorded.json()).toEqual({ recorded: true, event_id: recorded.request().postDataJSON().event_id })
  await page.screenshot({ path: testInfo.outputPath('screen-failure.png') })
  await failure.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(title).toBeVisible()
  expect(await title.evaluate((current, original) => current === original, previous)).toBe(false)
  expect(reportIds).toEqual([recorded.request().postDataJSON().event_id])
})

test('the Worker records a native Expo report with the app session', async ({ page, request, baseURL }) => {
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Synthetic telemetry is recorded on the local Worker only')
  const payload: ExpoErrorReport = {
    event_id: crypto.randomUUID(), source: 'app_error', platform: 'ios', app_version: '2.0.0',
    page_path: '/dashboard', context: 'Expo Router error boundary',
    error_chain: errorChainForTelemetry(new TypeError('Synthetic render error'), 'expo'),
  }
  expect((await request.post(BROWSER_ERROR_PATH, { data: payload })).status()).toBe(401)
  await loginAs(page.request, baseURL!)
  const recorded = await page.request.post(BROWSER_ERROR_PATH, { data: payload })
  expect(recorded.status()).toBe(200)
  expect(await recorded.json()).toEqual({ recorded: true, event_id: payload.event_id })
  // The dashboard hosted in the native app states no version: its requests carry the host app's.
  const { app_version: _, ...hosted } = { ...payload, event_id: crypto.randomUUID() }
  expect((await page.request.post(BROWSER_ERROR_PATH, { data: hosted })).status()).toBe(400)
  const fromHost = await page.request.post(BROWSER_ERROR_PATH, { data: hosted, headers: { 'X-Blawby-App-Version': '99.0.0 (1)' } })
  expect(fromHost.status()).toBe(200)
  expect(await fromHost.json()).toEqual({ recorded: true, event_id: hosted.event_id })
  expect((await page.request.post(BROWSER_ERROR_PATH, { data: { ...payload, event_id: crypto.randomUUID() }, headers: { 'X-Blawby-App-Version': '99.0.0 (1)' } })).status()).toBe(400)
  const unsafe = { ...payload, event_id: crypto.randomUUID(), error_chain: [{ name: 'TypeError', message: 'private conversation text' }] }
  expect((await page.request.post(BROWSER_ERROR_PATH, { data: unsafe })).status()).toBe(400)
})

test('a table reservation opened from a day keeps Calendar active and closes to the same date', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('restaurant')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await dismissPreviewToolbar(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  const root = `/dashboard/${tenant.slug}`
  const date = addLocalDays(tenant.seedDay, 7)
  const month = date.slice(0, 7)
  const product = tenant.products['tables-brooklyn']!
  const response = await page.request.get('/api/dashboard/bookings', { params: {
    org: tenant.slug, unit: 'slot', product_id: product.id, from: date, to: addLocalDays(date, 1),
  } })
  expect(response.status()).toBe(200)
  const { bookings } = await response.json() as { bookings: Array<{ booking_id: string; guest_name: string }> }
  const [booking] = bookings
  if (!booking) throw new Error('The restaurant fixture has no table reservation that day')

  const calendar = `${root}/calendar?view=month&month=${month}`
  await open(page, calendar)
  const cell = page.getByTestId(`month-${month}`).getByTestId(`day-${date}`)
  await cell.getByRole('link').click()
  const day = page.locator('#dashboard-panel-calendar-day')
  await expect(page).toHaveURL(url => url.pathname === `${root}/calendar/${date}`)
  const row = day.getByRole('link').filter({ hasText: booking.guest_name })
  const conversation = (await row.getAttribute('data-testid'))?.match(/^catalog-booking:(.+)$/)?.[1]
  if (!conversation) throw new Error('The day row must identify the reservation’s conversation')
  await row.click()

  const reservation = page.locator('#dashboard-panel-booking-details')
  const litTab = page.getByTestId('dashboard-nav').locator('a.dn-tab[aria-current="page"]')
  await expect(page).toHaveURL(`${root}/calendar/reservation/${booking.booking_id}?view=month&month=${month}&date=${date}`)
  await expect(litTab).toHaveAccessibleName('Calendar')
  await expect(reservation.getByTestId('catalog-message')).toHaveAttribute('href', `${root}/messages/${conversation}`)
  await page.screenshot({ path: testInfo.outputPath('calendar-table-reservation-1280.png') })

  await reservation.getByTestId('dashboard-record-close').click()
  await expect(page).toHaveURL(`${calendar}&date=${date}`)
  await expect(litTab).toHaveAccessibleName('Calendar')
  await expect(cell.getByRole('link')).toHaveAttribute('aria-current', 'page')
})

test('a host can change the amount requested from the reservation’s security deposit', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await dismissPreviewToolbar(page)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), sheet => sheet.getByTestId('notification-dismiss').click())
  await page.setViewportSize(EVIDENCE_PHONE)
  const calendar = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path: `/dashboard/${tenant.slug}/calendar` } })
  expect(calendar.status()).toBe(200)
  const inventory = catalogScreenDocumentSchema.parse(await calendar.json()).business_calendar?.operation
  const booking = inventory?.kind === 'inventory' && inventory.scope?.all_homes_window.bookings.find(stay => stay.product_id === tenant.products['cabin-64']?.id)
  if (!booking) throw new Error('The lodging fixture has no reservation for the deposit editor')

  const reservation = bookingEditorPath(tenant.slug, booking.booking_id)
  const deposit = `${reservation}/deposit`
  const depositRow = page.getByTestId('catalog-deposit')

  // Opened from the Calendar, the deposit and its amount stay over that reservation with Calendar lit, and closing the amount returns to the deposit.
  const fromCalendar = `/dashboard/${tenant.slug}/calendar/reservation/${booking.booking_id}`
  const litTab = page.getByTestId('dashboard-nav').locator('a.dn-tab[aria-current="page"]')
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, fromCalendar)
  await page.locator('#dashboard-panel-booking-details').getByTestId('catalog-deposit').click()
  await expect(page).toHaveURL(url => url.pathname === `${fromCalendar}/deposit`)
  await page.locator('#dashboard-panel-booking-deposit').getByTestId('catalog-required').click()
  await expect(page).toHaveURL(url => url.pathname === `${fromCalendar}/deposit/required`)
  const amount = page.locator('#dashboard-panel-booking-deposit-required')
  await expect(amount.getByRole('textbox', { name: 'Amount (THB)', exact: true })).toBeVisible()
  await expect(litTab).toHaveAttribute('href', new RegExp(`^/dashboard/${tenant.slug}/calendar(\\?|$)`))
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-deposit-required-from-calendar-1280.png') })
  await amount.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === `${fromCalendar}/deposit`)
  await expect(litTab).toHaveAttribute('href', new RegExp(`^/dashboard/${tenant.slug}/calendar(\\?|$)`))
  // The agreement prepared from that reservation stays under Calendar too: its deposit opens there and Cancel returns to the reservation.
  await open(page, fromCalendar)
  await page.locator('#dashboard-panel-booking-details').getByTestId('catalog-agreement').click()
  await expect(page).toHaveURL(url => url.pathname === `${fromCalendar}/agreement/prepare`)
  const prepare = page.locator('#dashboard-panel-booking-agreement-prepare')
  await expect(prepare.getByTestId('card-deposit')).toBeVisible()
  await expect(litTab).toHaveAttribute('href', new RegExp(`^/dashboard/${tenant.slug}/calendar(\\?|$)`))
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-agreement-prepare-from-calendar-1280.png') })
  await prepare.getByTestId('card-deposit').click()
  await expect(page).toHaveURL(url => url.pathname === `${fromCalendar}/deposit`)
  // Beside the reservation the prepare pane has no close of its own; adding a signed copy is its step with a Cancel, which returns to the reservation.
  await open(page, `${fromCalendar}/agreement/prepare?intent=store`)
  await prepare.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === fromCalendar)
  await expect(litTab).toHaveAttribute('href', new RegExp(`^/dashboard/${tenant.slug}/calendar(\\?|$)`))
  await page.setViewportSize(EVIDENCE_PHONE)

  await open(page, reservation)
  await depositRow.click()
  await expect(page).toHaveURL(url => url.pathname === deposit)
  const pane = page.locator('#dashboard-panel-booking-deposit')
  const required = pane.getByTestId('catalog-required')
  await expect(required.getByText('Amount you ask for', { exact: true })).toBeVisible()
  await expect(required.getByText('No deposit', { exact: true })).toBeVisible()
  const held = pane.getByTestId('catalog-held')
  await expect(held.getByText('Held now', { exact: true })).toBeVisible()
  await expect(held.getByText(formatMinorAmount(0, 'THB', 'en'), { exact: true })).toBeVisible()
  await expect(pane.getByText('Nothing recorded yet.', { exact: true })).toBeVisible()
  await expect(pane.getByRole('link', { name: 'Record money received', exact: true })).toBeVisible()
  await required.click()
  await expect(page).toHaveURL(url => url.pathname === `${deposit}/required`)
  await page.getByRole('textbox', { name: 'Amount (THB)', exact: true }).fill('240')
  try {
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(url => url.pathname === deposit)

    await open(page, reservation)
    const saved = formatMinorAmount(24000, 'THB', 'en')
    await expect(depositRow).toContainText(`${saved} not received yet`)
    await open(page, `${reservation}/agreement/prepare`)
    await page.getByTestId('card-deposit').click()
    await expect(page).toHaveURL(url => url.pathname === deposit)
    await expect(required).toContainText(saved)
    await captureWholePage(page, testInfo.outputPath('stay-host-parity-deposit-375.png'))
    await required.click()
    await expect(page.getByRole('textbox', { name: 'Amount (THB)', exact: true })).toHaveValue('240.00')
    await page.screenshot({ path: testInfo.outputPath('stay-host-parity-deposit-required-375.png') })
  } finally {
    const restored = await page.request.put(`/api/dashboard/bookings/${booking.booking_id}/deposit`, {
      params: { org: tenant.slug }, headers: authRequestHeaders(baseURL!), data: { deposit_minor: null },
    })
    expect(restored.status()).toBe(200)
    expect(await restored.json()).toMatchObject({ deposit: { required_minor: null } })
  }
})

test('an unreadable agreement PDF shows its catalog sentence and reports the cause', async ({ page, baseURL }) => {
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Damaged PDF and diagnostic reporting use the local Worker')
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const calendar = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path: `/dashboard/${tenant.slug}/calendar` } })
  expect(calendar.status()).toBe(200)
  const operation = catalogScreenDocumentSchema.parse(await calendar.json()).business_calendar?.operation
  if (operation?.kind !== 'inventory') throw new Error('The calendar has no homes grid')
  const booking = operation.scope?.all_homes_window.bookings.find(stay => stay.product_id === tenant.products['cabin-64']?.id)
  if (!booking) throw new Error('The lodging fixture has no reservation to use for the agreement')
  const agreement = await page.request.get(agreementScreenEndpoint(tenant.slug, booking.booking_id, 'prepare', bookingEditorPath(tenant.slug, booking.booking_id)))
  expect(agreement.status()).toBe(200)
  expect(await agreement.json()).toMatchObject({ mode: 'prepare', labels: { document_open_failed: 'This document could not be opened.' } })

  await open(page, bookingEditorPath(tenant.slug, booking.booking_id) + '/agreement/prepare')
  const choosing = page.waitForEvent('filechooser')
  await page.getByTestId('card-document').click()
  await (await choosing).setFiles({ name: 'damaged.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nDamaged test document') })
  await page.getByTestId('card-signers').click()
  await page.getByTestId('invite-name').fill('PDF review signer')
  await page.getByTestId('invite-email').fill('pdf-review@playwright.example')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  const report = page.waitForResponse(response =>
    new URL(response.url()).pathname === BROWSER_ERROR_PATH && response.request().postDataJSON().context === 'PDF viewer')
  await page.getByTestId('booking-agreement-prepare').click()
  const workspace = page.getByTestId('fullscreen-field-workspace')
  await expect(workspace.getByRole('alert')).toHaveText('This document could not be opened.')
  await expect(workspace.getByRole('button', { name: 'Request signatures', exact: true })).toBeDisabled()
  const recorded = await report
  expect(recorded.status()).toBe(200)
  expect(recorded.request().postDataJSON()).toMatchObject({ error_chain: [{ name: 'InvalidPDFException', message: '' }] })
})

test('Calendar shows its connection failure and opens after Retry', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.addLocatorHandler(page.getByTestId('notification-offer'), () => page.getByTestId('notification-dismiss').click())
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const endpoint = '**/api/dashboard/bookings/calendar?**'
  await page.route(endpoint, route => route.abort('internetdisconnected'))
  await open(page, `/dashboard/${tenant.slug}`)
  await page.getByRole('link', { name: 'Calendar', exact: true }).click()
  const card = page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Try again', exact: true }) })
  await expect(card.getByRole('heading')).toHaveText('Page could not be loaded')
  await expect(card).toContainText('Blawby couldn’t be reached. Check your connection, then try again.')
  await card.screenshot({ path: testInfo.outputPath('calendar-connection-failure.png') })
  await page.unroute(endpoint)
  await card.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByTestId('all-homes-grid')).toBeVisible()
  expect(errors).toEqual([])
})

test('Profile & availability keeps Time off and Google Calendar in reach on desktop', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner', tenant.organizationId)
  await page.setViewportSize({ width: 1280, height: 900 })
  const path = `/dashboard/account/profile/calendar/${tenant.organizationId}`
  await open(page, path)
  const menu = page.locator('#dashboard-panel-member-availability')
  await expect(menu.getByTestId('catalog-google-calendar')).toBeVisible()
  await expect(page).toHaveURL(new URL(path, baseURL).href)
  await saveDashboardFixesEvidence(page, testInfo, 'profile-availability-desktop-1280.png')
  await menu.getByTestId('catalog-time-off').click()
  await expect(page).toHaveURL(new URL(`${path}/time-off`, baseURL).href)
  await expect(page.locator('#dashboard-panel-member-time-off')).toBeVisible()
  await expect(menu).toBeVisible()
})

test('member hours keep the draft and Save when PUT cannot reach the server', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner', tenant.organizationId)
  const path = `/dashboard/account/profile/calendar/${tenant.organizationId}/hours/monday`
  await open(page, path)
  const field = page.getByRole('button', { name: 'Starts at', exact: true })
  await expect(field).toHaveText('9:00 AM')
  await field.click()
  await page.getByRole('button', { name: '10:00 AM', exact: true }).click()
  await page.route('**/api/organizations/*/members/*/scheduling', route =>
    route.request().method() === 'PUT' ? route.abort('internetdisconnected') : route.continue())
  const save = page.getByTestId('catalog-save')
  await save.click()
  const pane = page.locator('#dashboard-panel-member-hours-field')
  await expect(pane.getByRole('alert')).toHaveText('Blawby couldn’t be reached. Check your connection, then try again.')
  await expect(field).toHaveText('10:00 AM')
  await expect(save).toBeEnabled()
  await expect(pane.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  await pane.screenshot({ path: testInfo.outputPath('member-hours-save-failure.png') })
})

test('member hours conflict loads the saved hours and discards the draft', async ({ page, baseURL }) => {
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner', tenant.organizationId)
  const path = `/dashboard/account/profile/calendar/${tenant.organizationId}/hours/monday`
  const response = await page.goto(path)
  expect(response?.status()).toBe(200)
  const opened = await embeddedDashboardDocument(page, await response?.text(), path, 'member-hours-field')
  const { updated_at, weekly } = opened.availability_context!.scheduling!
  const pane = page.locator('#dashboard-panel-member-hours-field')
  const field = pane.getByRole('button', { name: 'Starts at', exact: true })
  await expect(field).toHaveText('9:00 AM')
  await field.click()
  await page.getByRole('button', { name: '10:00 AM', exact: true }).click()
  const advanced = await page.request.put(opened.schedule_control!.scheduling_path, {
    headers: { origin: baseURL! },
    data: { updated_at, weekly },
  })
  expect(advanced.status()).toBe(200)
  expect((await advanced.json()).scheduling.updated_at).not.toBe(updated_at)
  const conflict = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith('/scheduling'))
  await pane.getByTestId('catalog-save').click()
  expect((await conflict).status()).toBe(409)
  await expect(pane.getByRole('alert')).toHaveText('Member settings changed; reload before saving')
  await expect(field).toHaveText('10:00 AM')
  await expect(pane.getByTestId('catalog-save')).toBeDisabled()
  await pane.getByRole('button', { name: 'Load saved hours and discard edits', exact: true }).click()
  await expect(field).toHaveText('9:00 AM')
  await expect(pane.getByRole('alert')).toHaveCount(0)
})

test('All Homes draws its first dates from the calendar document and returns to Cabin 64 after opening its stay', async ({ page, baseURL }, testInfo) => {
  const benchmarkCpu = process.env.DASHBOARD_CALENDAR_BENCHMARK === '1' ? 4 : undefined
  const turns = process.env.DASHBOARD_CALENDAR_BENCHMARK_TURNS
  const arm = process.env.DASHBOARD_CALENDAR_BENCHMARK_ARM
  const pair = testInfo.repeatEachIndex
  const trace = Boolean(turns && pair === 10)
  if (benchmarkCpu) test.setTimeout(240_000)
  if (turns) {
    const ready = arm === 'candidate' ? `staging-${pair}` : pair === 0 ? 'candidate-ready' : `candidate-${pair - 1}`
    if (arm === 'candidate' && pair === 0) await writeFile(`${turns}/candidate-ready`, '')
    for (;;) {
      const present = await access(`${turns}/${ready}`).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      if (present) break
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  let mountMs: number | undefined
  let editVisibleMs: number | undefined
  const tenant = seededTenant('lodging')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const cabin = tenant.products['cabin-64']
  if (!cabin) throw new Error('The lodging fixture is missing Cabin 64')
  const path = `/dashboard/${tenant.slug}/calendar`
  const reads: Array<{ from: string; to: string; days: number; bytes: number; timing: string | null }> = []
  const errors: string[] = []
  const viewport: { width?: number; visibleDays?: number; top?: number; before?: { x: number; y: number }; after?: { x: number; y: number } } = {}
  page.on('pageerror', error => errors.push(error.message))
  // The grid's first dates are the calendar document's: read back through the document endpoint, not the page that drew them.
  async function readOpening() {
    const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path, pagination: 'grid' } })
    expect(response.status(), await response.text()).toBe(200)
    expect(response.headers()['x-d1-round-trip-count']).toBe('1')
    expect(Number(response.headers()['x-d1-rows-read'])).toBeGreaterThan(0)
    const body = await response.body()
    const operation = catalogScreenDocumentSchema.parse(JSON.parse(body.toString())).business_calendar?.operation
    if (operation?.kind !== 'inventory' || !operation.scope) throw new Error('The calendar document did not carry the homes grid')
    const payload = operation.scope.all_homes_window
    const { from, to } = payload
    const days = calendarDayOffset(from, to)
    expect(operation.scope.all_homes.viewport.max_days).toBe(ALL_HOMES_VISIBLE_DESKTOP_DAYS)
    expect(days).toBe(operation.scope.all_homes.viewport.max_days + 2)
    expect(payload.homes).toHaveLength(ALL_HOMES_PAGE_SIZE)
    expect(payload.pagination).toMatchObject({ total: 64, next_cursor: expect.any(String) })
    const exactDates = Array.from({ length: days }, (_, index) => addLocalDays(from, index))
    for (const { nights } of payload.homes) expect(nights.map(night => night.date)).toEqual(exactDates)
    reads.push({ from, to, days, bytes: body.length, timing: response.headers()['server-timing'] ?? null })
    const continuation = new URL(operation.scope.all_homes.viewport.endpoint, baseURL)
    continuation.searchParams.set('from', from)
    continuation.searchParams.set('to', to)
    const laterPages: Array<typeof payload> = []
    const cursors: string[] = []
    let nextCursor = payload.pagination!.next_cursor
    for (let count = payload.homes.length; count < 64; count += ALL_HOMES_PAGE_SIZE) {
      if (!nextCursor) throw new Error('The calendar did not return its next home cursor')
      cursors.push(nextCursor)
      continuation.searchParams.set('cursor', nextCursor)
      const later = await page.request.get(continuation.href)
      expect(later.status(), await later.text()).toBe(200)
      expect(later.headers()['x-d1-round-trip-count']).toBe('1')
      expect(later.headers()['x-d1-query-count']).toBe('1')
      const laterPage = homeCalendarWindowSchema.parse(await later.json())
      reads.push({ from, to, days, bytes: (await later.body()).length, timing: later.headers()['server-timing'] ?? null })
      expect(laterPage.homes).toHaveLength(Math.min(ALL_HOMES_PAGE_SIZE, 64 - count))
      expect(laterPage.pagination?.total).toBeUndefined()
      laterPages.push(laterPage)
      nextCursor = laterPage.pagination!.next_cursor
    }
    expect(nextCursor).toBeNull()
    const ordered = [payload, ...laterPages].flatMap(grid => grid.homes.map(row => row.home.product_id))
    expect(ordered).toEqual(Array.from({ length: 64 }, (_, index) => tenant.products[`cabin-${String(index + 1).padStart(2, '0')}`]?.id))
    return { from, to, days, payload, last: laterPages.at(-1)!, cursors, anchor: operation.scope.all_homes.viewport.anchor }
  }

  const requested: Array<{ from: string; to: string; cursor: string | null }> = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/dashboard/bookings/calendar' && url.searchParams.get('unit') === 'nights') {
      requested.push({ from: url.searchParams.get('from') ?? '', to: url.searchParams.get('to') ?? '', cursor: url.searchParams.get('cursor') })
    }
  })

  await page.setViewportSize(WIDE)
  const horizontal = page.getByTestId('all-homes-date-scroll')
  const vertical = page.getByTestId('all-homes-grid')
  const cdp = benchmarkCpu ? await page.context().newCDPSession(page) : undefined
  if (cdp) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: benchmarkCpu! })
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('#root [data-testid="all-homes-grid"]')) return
        performance.mark('all-homes-mounted')
        observer.disconnect()
      })
      observer.observe(document, { childList: true, subtree: true })
    })
  }
  const traceEvents: unknown[] = []
  const traceComplete = trace && cdp ? new Promise<void>(resolve => {
    cdp.on('Tracing.dataCollected', ({ value }) => traceEvents.push(...value))
    cdp.once('Tracing.tracingComplete', () => resolve())
  }) : undefined
  if (trace && cdp) await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,disabled-by-default-v8.cpu_profiler' })
  try {
    await open(page, path)
    await expect(page.getByRole('link', { name: 'Cabin 01', exact: true })).toBeInViewport()
    // The page request read the grid's first dates, so the browser reads none on arrival.
    expect(requested).toEqual([])
    // A lodging workspace's Calendar tab names its default view, so opening it reads the homes grid alone.
    await expect(page.getByRole('link', { name: 'Calendar', exact: true })).toHaveAttribute('href', `/dashboard/${tenant.slug}/calendar?view=homes`)
    if (cdp) mountMs = await page.evaluate(() =>
      performance.getEntriesByName('all-homes-mounted')[0]!.startTime
      - (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).responseEnd)
    const opening = await readOpening()
    const legacy = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path } })
    expect(legacy.status(), await legacy.text()).toBe(200)
    const legacyOperation = catalogScreenDocumentSchema.parse(await legacy.json()).business_calendar?.operation
    if (legacyOperation?.kind !== 'inventory' || !legacyOperation.scope) throw new Error('The cursorless Calendar document is missing')
    expect(new URL(legacyOperation.scope.all_homes.viewport.endpoint, baseURL).searchParams.get('view')).toBe('all_homes')
    expect(legacyOperation.scope.all_homes_window.homes).toHaveLength(64)
    expect(calendarDayOffset(legacyOperation.scope.all_homes_window.from, legacyOperation.scope.all_homes_window.to)).toBe(ALL_HOMES_FIRST_WINDOW_DAYS)
    const mobile = await page.request.get('/api/dashboard/bookings/calendar', {
      params: { view: 'screen', path, pagination: 'grid' }, headers: { 'sec-ch-ua-mobile': '?1' },
    })
    expect(mobile.status(), await mobile.text()).toBe(200)
    const mobileOperation = catalogScreenDocumentSchema.parse(await mobile.json()).business_calendar?.operation
    if (mobileOperation?.kind !== 'inventory' || !mobileOperation.scope) throw new Error('The mobile Calendar document is missing')
    const { all_homes: mobileScope, all_homes_window: mobileGrid } = mobileOperation.scope
    expect(mobileScope.viewport.max_days).toBe(ALL_HOMES_VISIBLE_PHONE_DAYS)
    expect(calendarDayOffset(mobileGrid.from, mobileGrid.to)).toBe(mobileScope.viewport.max_days + 2)
    const direct = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path: path + '?view=homes', pagination: 'grid' } })
    expect(direct.status(), await direct.text()).toBe(200)
    expect(direct.headers()['x-d1-round-trip-count']).toBe('1')
    const directCalendar = catalogScreenDocumentSchema.parse(await direct.json()).business_calendar
    expect(directCalendar?.operation?.kind).toBe('inventory')
    if (directCalendar?.operation?.kind !== 'inventory') throw new Error('The Homes view requires inventory')
    expect(directCalendar.operation.scope?.all_homes_window).toEqual(opening.payload)
    // The apps open the homes of one location; its homes and dates are one batch too, and its later homes keep the location.
    const cove = tenant.locations.cove
    if (!cove) throw new Error('The lodging fixture has no Cove location')
    const located = await page.request.get('/api/dashboard/bookings/calendar', { params: { org: tenant.slug, view: 'scope', location_id: cove.id, pagination: 'grid' } })
    expect(located.status(), await located.text()).toBe(200)
    expect(located.headers()['x-d1-round-trip-count']).toBe('1')
    const locatedScope = homeCalendarScopeSchema.parse(await located.json())
    const locatedGrid = locatedScope.all_homes_window
    const locatedNext = new URL(locatedScope.all_homes.viewport.endpoint, baseURL)
    expect(locatedNext.searchParams.get('location_id')).toBe(cove.id)
    locatedNext.searchParams.set('from', locatedGrid.from)
    locatedNext.searchParams.set('to', locatedGrid.to)
    locatedNext.searchParams.set('cursor', locatedGrid.pagination!.next_cursor!)
    const locatedTwo = await page.request.get(locatedNext.href)
    expect(locatedTwo.status(), await locatedTwo.text()).toBe(200)
    expect(homeCalendarWindowSchema.parse(await locatedTwo.json()).homes.map(row => row.home.product_id))
      .toEqual(Array.from({ length: ALL_HOMES_PAGE_SIZE }, (_, index) => tenant.products[`cabin-${String(ALL_HOMES_PAGE_SIZE + index + 1).padStart(2, '0')}`]?.id))
    const firstHome = opening.payload.homes.find(row => row.home.product_id === tenant.products['cabin-01']?.id)
    if (!firstHome) throw new Error('The opening window is missing Cabin 01')
    // The nights of Cabin 01 between the grid's left and right edges.
    const shownDates = () => page.evaluate(prefix => {
      const { left, right } = document.querySelector('[data-testid="all-homes-date-scroll"]')!.getBoundingClientRect()
      return [...document.querySelectorAll(`[data-testid="all-homes-grid"] [data-testid^="${prefix}"]`)]
        .filter(cell => { const box = cell.getBoundingClientRect(); return box.right > left && box.left < right })
        .map(cell => cell.getAttribute('data-testid')!.slice(prefix.length)).sort()
    }, `night-${firstHome.home.product_id}-`)
    const shown = await shownDates()
    const pricedNight = firstHome.nights.find(night => shown.includes(night.date) && night.available && !night.booking_id && night.price_minor !== null)
    if (pricedNight?.price_minor == null) throw new Error('Cabin 01 has no priced available night on screen')
    const price = opening.payload.price_labels[firstHome.home.currency]?.[pricedNight.price_minor]
    if (!price) throw new Error('The inventory is missing the displayed nightly price')
    const cell = vertical.getByTestId(`night-${firstHome.home.product_id}-${pricedNight.date}`)
    await expect(cell).toContainText(price.visible)
    expect(await cell.getAttribute('aria-label')).toContain(price.spoken)
    const width = await horizontal.evaluate(element => element.clientWidth)
    const { day_column_width: dayWidth, home_column_width: homeWidth, row_height: rowHeight } = opening.payload.presentation
    const visibleDays = Math.ceil((width - Math.min(homeWidth, Math.floor(width * 0.48))) / dayWidth)
    viewport.width = width
    viewport.visibleDays = visibleDays
    expect(opening.days).toBe(ALL_HOMES_VISIBLE_DESKTOP_DAYS + 2)

    const gridBox = await horizontal.boundingBox()
    if (!gridBox) throw new Error('The calendar scroller did not have a visible viewport')
    const viewportFrom = opening.anchor
    const entered = addLocalDays(viewportFrom, visibleDays)
    const lastShown = addLocalDays(entered, -1)
    expect(entered < opening.payload.to).toBe(true)
    const seededRight = addLocalDays(opening.payload.to, -1)
    await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + gridBox.height / 2)
    let offset = 0
    const scrollDate = async (columns: number) => {
      await page.mouse.wheel((columns - offset) * dayWidth, 0)
      offset = columns
    }
    const distanceToEdge = calendarDayOffset(lastShown, seededRight)
    if (trace) await page.evaluate(() => performance.mark('calendar-horizontal-start'))
    await scrollDate(distanceToEdge)
    await expect(vertical.getByTestId(`night-${firstHome.home.product_id}-${seededRight}`)).toBeInViewport()
    expect(requested).toEqual([])
    if (trace) await page.evaluate(() => performance.mark('calendar-horizontal-end'))
    await scrollDate(0)
    await expect.poll(shownDates).toEqual(shown)

    await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + gridBox.height / 2)
    await page.mouse.wheel(0, rowHeight)
    await expect.poll(() => vertical.evaluate(element => element.scrollTop)).toBe(rowHeight)
    expect(requested).toEqual([])
    const repeated = opening.payload.homes.at(-1)!
    const renamed = repeated.home.internal_name + ' renamed'
    await page.route(url => url.pathname === '/api/dashboard/bookings/calendar' && url.searchParams.get('cursor') === opening.cursors[0], async route => {
      const response = await route.fetch()
      const payload = homeCalendarWindowSchema.parse(await response.json())
      const duplicate = { ...repeated, home: { ...repeated.home, internal_name: renamed },
        nights: repeated.nights.filter(night => night.date >= payload.from && night.date < payload.to) }
      await route.fulfill({ response, json: { ...payload, homes: [duplicate, ...payload.homes] } })
    }, { times: 1 })
    for (const [index, cursor] of opening.cursors.entries()) {
      const next = page.waitForResponse(response => response.url().includes('/api/dashboard/bookings/calendar') && new URL(response.url()).searchParams.get('cursor') === cursor)
      await page.mouse.wheel(0, 6_000)
      expect((await next).status()).toBe(200)
      const firstOnPage = (index + 1) * ALL_HOMES_PAGE_SIZE + 1
      await vertical.getByRole('link', { name: `Cabin ${String(firstOnPage).padStart(2, '0')}`, exact: true }).waitFor({ state: 'attached' })
      expect(requested).toEqual(opening.cursors.slice(0, index + 1).map(cursor => ({ from: viewportFrom, to: entered, cursor })))
      if (index === 0) {
        await expect(vertical.getByRole('link', { name: renamed, exact: true })).toBeInViewport()
        await expect(vertical.getByRole('link', { name: renamed, exact: true })).toHaveCount(1)
        await expect(vertical.getByRole('link', { name: repeated.home.internal_name, exact: true })).toHaveCount(0)
      }
    }
    await page.mouse.wheel(0, 6_000)
    await expect(page.getByRole('link', { name: 'Cabin 64', exact: true })).toBeInViewport()
    const original = await vertical.evaluate(element => element.scrollTop)
    viewport.top = original
    const continuationReads = opening.cursors.map(cursor => ({ from: viewportFrom, to: entered, cursor }))
    expect(requested).toEqual(continuationReads)
    await scrollDate(1)
    const entering = vertical.getByTestId(`night-${cabin.id}-${entered}`)
    await expect(entering).toBeInViewport()
    await expect(entering).not.toHaveText('…')
    const extensionReads = opening.cursors.map(cursor => ({ from: entered, to: addLocalDays(entered, 1), cursor }))
    await expect.poll(() => requested).toEqual([...continuationReads, ...extensionReads])
    await scrollDate(distanceToEdge + 1)
    const pastOpening = { from: opening.payload.to, to: addLocalDays(opening.payload.to, 1), cursor: null }
    await expect.poll(() => requested).toEqual([
      ...continuationReads, ...extensionReads, pastOpening,
      ...opening.cursors.map(cursor => ({ from: addLocalDays(entered, 1), to: pastOpening.to, cursor })),
    ])
    await expect(vertical.getByTestId(`night-${cabin.id}-${pastOpening.from}`)).not.toHaveText('…')
    await scrollDate(1)

    const june = opening.last.bookings.find(stay => stay.product_id === cabin.id && stay.guest_name === 'June Park')
    if (!june?.to) throw new Error('The signed Calendar data did not authorize the Cabin 64 reservation')
    const stay = vertical.getByRole('button', { name: /^Cabin 64,.*June Park/ })
    await expect(stay).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('calendar-paged-desktop.png') })
    const before = await stay.boundingBox()
    if (!before) throw new Error('The Cabin 64 reservation had no visible position')
    viewport.before = { x: before.x, y: before.y }
    await stay.click()
    await expect(page).toHaveURL(june.to)
    // The record leads with its guest's group, and names the home it is in under it.
    const juneRecord = page.locator('#dashboard-panel-booking-details')
    await expect(juneRecord.getByRole('heading', { name: /^June(’s group of \d+)?$/ })).toBeVisible()
    await expect(juneRecord).toContainText(cabin.name)
    await page.goBack()
    await expect(page).toHaveURL(path)
    await expect(stay).toBeInViewport()
    const after = await stay.boundingBox()
    if (!after) throw new Error('The Cabin 64 reservation did not return to its visible position')
    viewport.after = { x: after.x, y: after.y }
    expect(Math.abs(after.x - before.x)).toBeLessThan(dayWidth)
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(rowHeight)
    await page.screenshot({ path: testInfo.outputPath('calendar-cabin64-after-back.png') })

    // Bring June's entire stay into view so its last night differs from the date shown on the bar.
    await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + gridBox.height / 2)
    await page.mouse.wheel(-3 * dayWidth, 0)
    const adjacentHome = tenant.products['cabin-63']
    if (!adjacentHome) throw new Error('The lodging fixture is missing Cabin 63')
    const nightInCabin63 = (date: string) => vertical.getByTestId(`night-${adjacentHome.id}-${date}`)
    await expect(nightInCabin63(june.check_in_date)).toBeInViewport()
    const lastNight = addLocalDays(june.check_out_date, -1)
    const fromCell = nightInCabin63(lastNight)
    await fromCell.press('ArrowDown')
    await expect(stay).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(fromCell).toBeFocused()

    await page.keyboard.press('Shift+ArrowLeft')
    await expect(nightInCabin63(addLocalDays(lastNight, -1))).toBeFocused()
    await page.keyboard.press('Shift+ArrowLeft')
    // The selection names its days, the home as its row does, and its length.
    const shortDay = (date: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(Date.parse(date))
    const cabin63Name = opening.last.homes.find(row => row.home.product_id === adjacentHome.id)?.home.internal_name
    if (!cabin63Name) throw new Error('The signed calendar did not include Cabin 63')
    await expect(page.getByText(`${shortDay(addLocalDays(lastNight, -2))} – ${shortDay(lastNight)} · ${cabin63Name} · 3 nights`, { exact: true })).toBeVisible()

    const niran = opening.payload.bookings.find(stay => stay.product_id === tenant.products['cabin-02']?.id && stay.guest_name === 'Niran Chai')
    if (!niran) throw new Error('The signed calendar did not include the overlapping Cabin 02 stay')
    const listBookings = async (selection: Record<string, string>): Promise<Array<{ booking_id: string; product_id: string }>> => {
      const response = await page.request.get('/api/dashboard/bookings', { params: {
        org: tenant.slug, unit: 'nights', from: june.check_in_date, to: june.check_out_date, ...selection,
      } })
      expect(response.status()).toBe(200)
      return (await response.json()).bookings
    }
    const singleHome = await listBookings({ product_id: cabin.id })
    expect(singleHome).toHaveLength(1)
    expect(singleHome[0]).toMatchObject({ booking_id: june.booking_id, product_id: cabin.id })
    expect(await listBookings({ product_ids: JSON.stringify([cabin.id]) })).toEqual(singleHome)
    const bothHomes = await listBookings({ product_ids: JSON.stringify([cabin.id, niran.product_id]) })
    expect(bothHomes.map(stay => stay.booking_id).sort()).toEqual([june.booking_id, niran.booking_id].sort())

    const cabinInventory = opening.last.homes.find(row => row.home.product_id === cabin.id)
    if (!cabinInventory?.night_editor) throw new Error('The signed calendar did not authorize editing Cabin 64')
    const cabinToday = tenant.seedDay
    const pastRange = { from: addLocalDays(cabinToday, -1), to: cabinToday }
    const readback = cabinInventory.night_editor.readback
    async function readPastNight() {
      const response = await page.request.get(readback, { params: pastRange })
      expect(response.status()).toBe(200)
      const inventory = homeCalendarSelectionSchema.parse(await response.json())
      expect(inventory.homes.map(row => row.home.product_id)).toEqual([cabin.id])
      const night = inventory.homes[0]?.nights.find(night => night.date === pastRange.from)
      if (!night) throw new Error('The signed calendar did not return the past night')
      return { available: night.available, closed: night.closed, price_minor: night.price_minor }
    }
    const beforeRejectedWrite = await readPastNight()
    const staleWrite = await page.request.put(cabinInventory.night_editor.path, {
      data: { ...pastRange, closed: !beforeRejectedWrite.closed },
    })
    expect(staleWrite.status(), await staleWrite.text()).toBe(422)
    expect((await staleWrite.json()).data.code).toBe('STAY_NIGHT_IN_PAST')
    expect(await readPastNight()).toEqual(beforeRejectedWrite)

    const filters = page.getByRole('button', { name: 'Search', exact: true })
    const search = page.getByRole('searchbox', { name: 'Search', exact: true })
    await expect(search).toHaveCount(0)
    await filters.click()
    await expect(search).toBeVisible()
    await search.fill('June Park')
    const result = page.getByTestId('calendar-booking-result-' + june.booking_id)
    await expect(result).toContainText('June Park')
    await expect(page).toHaveURL(url => url.searchParams.get('q') === 'June Park')
    await page.screenshot({ path: testInfo.outputPath('calendar-booking-search-results.png') })
    await result.click()
    const revealed = new URLSearchParams({ date: june.check_in_date, month: june.check_in_date.slice(0, 7) })
    await expect(page).toHaveURL(`${june.to}?${revealed}`)
    await page.goBack()
    await expect(page).toHaveURL(`${path}?${revealed}`)
    await expect(search).toHaveCount(0)
    await expect(stay).toBeInViewport()
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize(PHONE)
    await expect(filters).toBeVisible()
    await expect(vertical.getByRole('link', { name: 'Cabin 64', exact: true })).toBeInViewport()
    await expect(page.getByRole('button', { name: 'View: Homes', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('calendar-paged-phone.png') })
    await page.screenshot({ path: testInfo.outputPath('calendar-shared-header-compact.png') })
    await expect(search).toHaveCount(0)
    await page.setViewportSize(EVIDENCE_PHONE)
    await page.screenshot({ path: testInfo.outputPath('calendar-search-closed-375.png') })
    await filters.click()
    await expect(search).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-search-375.png') })
    await expect(search).toHaveValue('')
    const currentMonth = june.check_in_date.slice(0, 7)
    const nextMonth = addLocalDays(currentMonth + '-01', 31).slice(0, 7)
    const monthLabel = (month: string, monthStyle: 'short' | 'long', year?: 'numeric') =>
      new Intl.DateTimeFormat('en', { month: monthStyle, year, timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'))
    await page.getByRole('button', { name: monthLabel(currentMonth, 'long', 'numeric'), exact: true }).click()
    if (nextMonth.slice(0, 4) !== currentMonth.slice(0, 4)) await page.getByRole('button', { name: 'Next year', exact: true }).click()
    await page.getByRole('button', { name: monthLabel(nextMonth, 'short'), exact: true }).click()
    await expect(page.getByRole('button', { name: monthLabel(nextMonth, 'long', 'numeric'), exact: true })).toBeVisible()
    const readCount = requested.length
    await open(page, path)
    await expect(page.getByRole('link', { name: 'Cabin 01', exact: true })).toBeInViewport()
    expect(requested.slice(readCount)).toEqual([])
    expect(errors).toEqual([])
    if (cdp) {
      const first = opening.payload.homes[0]!
      const openNight = first.nights.find(night => night.date >= opening.anchor && night.available && !night.closed)
      if (!openNight) throw new Error('The benchmark needs an open night')
      const cell = vertical.getByTestId(`night-${first.home.product_id}-${openNight.date}`)
      await cell.evaluate(node => {
        const observer = new MutationObserver(() => {
          if (![...document.querySelectorAll('[role="button"], button')].some(button =>
            button.textContent?.trim() === 'Edit selected nights' && button.getClientRects().length > 0)) return
          performance.mark('edit-selected-nights-visible')
          observer.disconnect()
        })
        node.addEventListener('click', () => {
          performance.mark('calendar-night-tap')
          observer.observe(document, { childList: true, subtree: true, attributes: true })
        }, { capture: true, once: true })
      })
      await cell.click()
      await expect(page.getByRole('button', { name: 'Edit selected nights', exact: true })).toBeVisible()
      editVisibleMs = await page.evaluate(() => performance.measure('calendar-night-edit', 'calendar-night-tap', 'edit-selected-nights-visible').duration)
    }
  } finally {
    const benchmark = testInfo.outputPath('calendar-viewport-reads.json')
    if (traceComplete && cdp) {
      await cdp.send('Tracing.end')
      await traceComplete
      await writeFile(testInfo.outputPath('calendar-trace.json'), JSON.stringify({ traceEvents }))
    }
    await writeFile(benchmark, JSON.stringify({ pair, trace, benchmarkCpu, mountMs, editVisibleMs, reads, viewport, errors }, null, 2))
    await testInfo.attach('calendar-viewport-reads', { path: benchmark, contentType: 'application/json' })
    if (turns) await writeFile(`${turns}/${arm}-${pair}`, '')
  }
})

test('Catalog finds an accented offering beyond page one and stops at an exact page', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const created: string[] = []
  const endpoint = '/api/dashboard/catalog'
  const path = `/dashboard/${tenant.slug}/products?kind=service`
  try {
    await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner', tenant.organizationId)
    await dismissPreviewToolbar(page)
    const read = async (pagination = 'grid') => {
      const response = await page.request.get(endpoint, { params: { org: tenant.slug, document: 'true', pagination, kind: 'service' } })
      expect(response.status(), await response.text()).toBe(200)
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    const add = async (name: string) => {
      const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'create_product',
        args: { organization_id: tenant.organizationId, kind: 'service', name, active: true, idempotency_key: 'catalog-search-' + created.length } })
      expect(response.status(), await response.text()).toBe(200)
      const { product } = mcpData<{ product: Product }>(await response.json())
      created.push(product.id)
      return product.id
    }
    const initial = await read()
    expect(initial.cards?.length).toBe(2)
    for (const name of ['Appeals', 'Contracts', 'Estate Administration', 'Guardianship', 'Mediation', 'Tenant Advocacy']) await add(name)
    const exact = await read()
    expect(exact.cards).toHaveLength(8)
    expect(exact.card_page).toMatchObject({ next: null, counts: { service: 8 } })
    const target = await add('Éstate Planning')
    const first = await read()
    expect(first.cards).toHaveLength(8)
    expect(first.cards?.map(card => card.id)).not.toContain(target)
    expect(first.card_page?.counts?.service).toBe(9)
    const next = first.card_page?.next
    if (!next) throw new Error('The ninth offering needs a continuation')
    const tail = await page.request.get(next)
    expect(tail.status(), await tail.text()).toBe(200)
    const last = catalogScreenDocumentSchema.parse(await tail.json())
    expect(last.cards?.map(card => card.id)).toEqual([target])
    expect(last.card_page).toMatchObject({ next: null, counts: { service: 9 } })
    const legacy = await read('')
    expect(legacy.cards).toHaveLength(9)
    expect(legacy.card_page).toBeUndefined()
    await page.setViewportSize(WIDE)
    await open(page, path)
    // A workspace whose calendar opens on bookings names the month, so opening it reads the bookings alone.
    await expect(page.getByRole('link', { name: 'Calendar', exact: true })).toHaveAttribute('href', `/dashboard/${tenant.slug}/calendar?view=month`)
    const lookup = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === endpoint && url.searchParams.get('q') === 'ESTATE PLANNING'
    })
    await page.getByRole('link', { name: 'Search practice areas', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Search practice areas', exact: true }).fill('ESTATE PLANNING')
    const matching = await lookup
    expect(matching.status(), await matching.text()).toBe(200)
    expect(catalogScreenDocumentSchema.parse(await matching.json()).cards?.map(card => card.id)).toEqual([target])
    await expect(page.getByText('Éstate Planning', { exact: true })).toBeVisible()
    await page.setViewportSize(EVIDENCE_PHONE)
    await captureWholePage(page, testInfo.outputPath('menu-parity-catalog-search-375.png'))
    await page.setViewportSize(WIDE)
    await page.getByRole('searchbox', { name: 'Search practice areas', exact: true }).fill('Pineapple')
    await expect(page.getByText('No practice areas or consultations match your search.', { exact: true })).toBeVisible()
    await expect(page.getByText('Éstate Planning', { exact: true })).toHaveCount(0)
  } finally {
    try {
      for (const productId of created) {
        const response = await page.request.delete(`/api/editor/organizations/${tenant.organizationId}/products/${productId}`)
        expect(response.status(), await response.text()).toBe(200)
      }
    } finally { await release() }
  }
})

test('Catalog keeps earlier listings when it loads the next page on desktop and phone', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const path = `/dashboard/${tenant.slug}/products`
  const location = tenant.locations.cove
  if (!location) throw new Error('The lodging fixture has no Cove location')
  const filtered = await page.request.get('/api/dashboard/catalog', { params: { org: tenant.slug, document: 'true', pagination: 'grid', location_id: location.id } })
  expect(filtered.status(), await filtered.text()).toBe(200)
  expect(filtered.headers()['x-d1-round-trip-count']).toBe('1')
  const filteredPage = catalogScreenDocumentSchema.parse(await filtered.json())
  expect(filteredPage.cards?.map(row => row.id)).toEqual(Array.from({ length: 8 }, (_, index) => tenant.products[`cabin-0${index + 1}`]?.id))
  expect(new URL(filteredPage.card_page!.next!, baseURL).searchParams.get('location_id')).toBe(location.id)
  for (const [label, viewport] of [['desktop', WIDE], ['phone', PHONE]] as const) {
    await page.setViewportSize(viewport)
    const opening = await page.request.get('/api/dashboard/catalog', { params: { org: tenant.slug, document: 'true', pagination: 'grid' } })
    expect(opening.status(), await opening.text()).toBe(200)
    expect(opening.headers()['x-d1-round-trip-count']).toBe('1')
    const data = catalogScreenDocumentSchema.parse(await opening.json())
    expect(data.cards?.map(row => row.id)).toEqual(Array.from({ length: 8 }, (_, index) => tenant.products[`cabin-0${index + 1}`]?.id))
    const nextPath = data.card_page?.next
    if (!nextPath) throw new Error('The first catalog page did not have a continuation')
    const request = new URL(nextPath, baseURL)
    const isContinuation = (value: URL) => value.pathname === request.pathname && value.search === request.search
    if (label === 'phone') await page.route(isContinuation, route => route.fulfill({ status: 503, body: 'synthetic failure' }), { times: 1 })
    const continued = page.waitForResponse(response => isContinuation(new URL(response.url())))
    await open(page, path)
    const first = page.getByTestId(`selector-item-${tenant.products['cabin-01']?.id}`)
    await expect(first).toBeVisible()
    const ninth = page.getByTestId(`selector-item-${tenant.products['cabin-09']?.id}`)
    await page.getByTestId(`selector-item-${tenant.products['cabin-08']?.id}`).scrollIntoViewIfNeeded()
    expect((await continued).status()).toBe(label === 'phone' ? 503 : 200)
    if (label === 'phone') {
      const failure = page.getByTestId('catalog-page-failure')
      await expect(failure).toBeVisible()
      await expect(failure).not.toContainText('synthetic failure')
      await expect(first).toHaveCount(1)
      await failure.getByRole('button', { name: 'Try again' }).click()
    }
    await ninth.scrollIntoViewIfNeeded()
    await expect(ninth).toBeInViewport()
    await expect(first).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath(`catalog-paged-${label}.png`) })
  }
})

test('A stay on held nights is refused naming the stay there, added anyway by the owner, and drawn under it in the home\'s row', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  let added: string | undefined
  try {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const home = tenant.products['cabin-02'] ?? (() => { throw new Error('The lodging fixture is missing Cabin 02') })()
    const path = `/dashboard/${tenant.slug}/calendar`
    // The calendar document is read through its endpoint, not the page that draws it.
    const stays = async () => {
      const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path, pagination: 'grid' } })
      expect(response.status(), await response.text()).toBe(200)
      const operation = catalogScreenDocumentSchema.parse(await response.json()).business_calendar?.operation
      if (operation?.kind !== 'inventory' || !operation.scope) throw new Error('The calendar document did not carry the homes grid')
      return operation.scope.all_homes_window.bookings.filter(stay => stay.product_id === home.id)
    }
    const holder = (await stays()).find(stay => stay.guest_name === 'Niran Chai')
    if (!holder) throw new Error('The signed calendar did not include the Cabin 02 stay')
    expect(holder.overbooked).toBeUndefined()

    await page.setViewportSize(WIDE)
    await open(page, `/dashboard/${tenant.slug}/bookings/stay/new?${new URLSearchParams({ product_id: home.id, check_in_date: holder.check_in_date, check_out_date: holder.check_out_date })}`)
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Overlap Guest')
    await page.getByRole('textbox', { name: /^Stay total/ }).fill('100')
    const write = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/bookings' && response.request().method() === 'POST')
    const refused = write()
    await page.getByTestId('catalog-save').click()
    expect((await refused).status()).toBe(409)
    const warning = page.getByTestId('catalog-override')
    // The line names the stay and its days as the form writes a day, and the refusal is brought into view and read.
    const day = (date: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
    await expect(warning).toContainText(`Niran Chai · ${day(holder.check_in_date)} – ${day(holder.check_out_date)}`)
    await expect(warning).toBeFocused()
    await expect(warning).toBeInViewport({ ratio: 1 })
    expect((await stays()).map(stay => stay.booking_id)).toEqual([holder.booking_id])
    // The refusal was about the form as it was sent: changing it withdraws the refusal and Add anyway, until it is refused again.
    await page.getByRole('textbox', { name: /^Stay total/ }).fill('120')
    await expect(warning).toHaveCount(0)
    const refusedAgain = write()
    await page.getByTestId('catalog-save').click()
    expect((await refusedAgain).status()).toBe(409)
    await expect(warning).toContainText('Niran Chai')

    const accepted = write()
    await warning.getByRole('button', { name: 'Add anyway', exact: true }).click()
    const response = await accepted
    expect(response.status(), await response.text()).toBe(201)
    expect(response.request().postDataJSON()).toMatchObject({ overbooking: true })
    const both = await stays()
    expect(both).toHaveLength(2)
    const later = both.find(stay => stay.booking_id !== holder.booking_id)!
    added = later.booking_id
    expect(later).toMatchObject({ guest_name: 'Overlap Guest', overbooked: true, check_in_date: holder.check_in_date, check_out_date: holder.check_out_date })
    expect(both.find(stay => stay.booking_id === holder.booking_id)?.overbooked).toBeUndefined()

    // Both stays are bars of their own in the home's row: the holder above, the overbooked stay under it, neither under 16pt.
    await open(page, `${path}?date=${holder.check_in_date}`)
    const above = page.getByTestId('stay-' + holder.booking_id)
    const below = page.getByTestId('stay-' + later.booking_id)
    await expect(above).toBeAttached()
    await expect(below.getByText('Overlap', { exact: true })).toBeVisible()
    await expect(below).not.toContainText('Overlap Guest')
    const upper = (await above.boundingBox())!
    const lower = (await below.boundingBox())!
    expect(upper.height).toBeGreaterThanOrEqual(16)
    expect(lower.height).toBeGreaterThanOrEqual(16)
    expect(lower.y).toBeGreaterThanOrEqual(upper.y + upper.height)
    expect(Math.abs(lower.x - upper.x)).toBeLessThan(1)
    await below.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('calendar-overbooked.png') })
    await below.click()
    await expect(page).toHaveURL(`${path}/reservation/${later.booking_id}?date=${holder.check_in_date}`)
    await expect(page.getByTestId('all-homes-grid')).toBeVisible()
    const overlapRecord = page.locator('#dashboard-panel-booking-details')
    await expect(overlapRecord.getByRole('heading', { name: /^Overlap(’s group of \d+)?$/ })).toBeVisible()
    await expect(overlapRecord).toContainText(home.name)
  } finally {
    try {
      if (added) {
        const read = await page.request.get(`/api/dashboard/bookings/${added}`, { params: { org: tenant.slug } })
        expect(read.status(), await read.text()).toBe(200)
        const { booking } = await read.json() as { booking: { version: number } }
        const cancelled = await page.request.post(`/api/dashboard/bookings/${added}/cancel`, { params: { org: tenant.slug }, data: { version: booking.version } })
        expect(cancelled.status(), await cancelled.text()).toBe(200)
      }
    } finally { await release() }
  }
})

test('A host moves a guest to another free home from the reservation, and All Homes draws the stay in that home\'s row', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  let added: string | undefined
  try {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const [from, to] = ['cabin-03', 'cabin-04'].map(key => tenant.products[key] ?? (() => { throw new Error(`The lodging fixture is missing ${key}`) })())
    // Two nights both homes have open, and the night after them open in Cabin 04, read from the calendar that draws them.
    const start = addLocalDays(tenant.seedDay, 120)
    const nights = async (home: { id: string }) => {
      const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { org: tenant.slug, view: 'all_homes', unit: 'nights', product_id: home.id, from: start, to: addLocalDays(start, 45) } })
      expect(response.status(), await response.text()).toBe(200)
      return new Map(homeCalendarWindowSchema.parse(await response.json()).homes[0]!.nights.map(night => [night.date, night.available && !night.booking_id]))
    }
    const [open1, open2] = [await nights(from), await nights(to)]
    const checkIn = [...open1.keys()].find(date => [date, addLocalDays(date, 1)].every(day => open1.get(day) && open2.get(day)) && open2.get(addLocalDays(date, 2)))
    if (!checkIn) throw new Error('Cabin 03 and Cabin 04 share no two open nights followed by an open Cabin 04 night')
    const checkOut = addLocalDays(checkIn, 2)
    const created = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
      product_id: from.id, check_in_date: checkIn, check_out_date: checkOut, guest_name: 'Moving Guest', adults: 1, children: 0, infants: 0, total_minor: 20_000, idempotency_key: crypto.randomUUID() } })
    expect(created.status(), await created.text()).toBe(201)
    added = (await created.json() as { booking: { booking_id: string } }).booking.booking_id

    await page.setViewportSize(WIDE)
    const path = `/dashboard/${tenant.slug}/calendar`
    const coldRequests: string[] = []
    const observeCold = (request: import('@playwright/test').Request) => { if (new URL(request.url()).pathname.startsWith('/api/')) coldRequests.push(new URL(request.url()).pathname + new URL(request.url()).search) }
    page.on('request', observeCold)
    await open(page, `${path}/reservation/${added}?date=${checkIn}`)
    const details = page.locator('#dashboard-panel-booking-details')
    await expect(details.getByRole('link', { name: 'Manage reservation', exact: true })).toBeVisible()
    page.off('request', observeCold)
    await writeFile(testInfo.outputPath('stay-host-parity-reservation-cold-requests.json'), JSON.stringify(coldRequests, null, 2))
    // Changing the home is one of the changes Manage reservation holds.
    await details.getByRole('link', { name: 'Manage reservation', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === `${path}/reservation/${added}/manage`)
    await page.locator('#dashboard-panel-booking-manage').getByRole('link', { name: /^Change home/ }).click()
    await expect(page).toHaveURL(url => url.pathname === `${path}/reservation/${added}/home`)
    await page.getByRole('radio', { name: /^Cabin 04\b/ }).click()
    const moved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/dashboard/bookings/${added}/home` && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Move guest', exact: true }).click()
    const response = await moved
    expect(response.status(), await response.text()).toBe(200)
    // Read back through the booking's own read, not the write's answer.
    const read = await page.request.get(`/api/dashboard/bookings/${added}`, { params: { org: tenant.slug } })
    expect(read.status(), await read.text()).toBe(200)
    expect((await read.json() as { booking: { product_id: string; check_in_date: string; total_minor: number } }).booking).toMatchObject({ product_id: to.id, check_in_date: checkIn, total_minor: 20_000 })

    // All Homes draws the stay in Cabin 04's row; a booked night draws under the bar, so the row is measured at its open check-out night.
    await open(page, `${path}?date=${checkIn}`)
    const bar = page.getByTestId('stay-' + added)
    await expect(bar).toBeVisible()
    const row = (await page.getByTestId(`night-${to.id}-${checkOut}`).boundingBox())!
    const drawn = (await bar.boundingBox())!
    expect(drawn.y).toBeGreaterThanOrEqual(row.y)
    expect(drawn.y + drawn.height).toBeLessThanOrEqual(row.y + row.height)
    await page.screenshot({ path: testInfo.outputPath('calendar-moved-stay.png') })

    // Cancelling is one short decision: its sheet is as tall as what it holds, with the destructive action in view.
    await page.setViewportSize(PHONE)
    await open(page, `${path}/reservation/${added}/cancel?date=${checkIn}`)
    const sheet = page.locator('[data-shell="sheet"]')
    const cancel = sheet.getByRole('button', { name: 'Cancel stay', exact: true })
    await expect(cancel).toBeInViewport({ ratio: 1 })
    const box = (await sheet.boundingBox())!
    // A full-height sheet starts 96 points below the top of the screen.
    expect(box.height).toBeLessThan(PHONE.height - 96)
    await page.screenshot({ path: testInfo.outputPath('cancel-stay-sheet.png') })
    // Cancelled, the stay has no Cancel screen left to read: the sheet returns to the reservation without asking for it again.
    const missing: string[] = []
    page.on('response', response => { if (response.request().method() === 'GET' && response.status() === 404) missing.push(response.url()) })
    // The sheet is reading itself again, as when the reader comes back to the page, while the stay is cancelled.
    const answered = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/dashboard/bookings/${added}/cancel`)
    await page.route(url => url.pathname === '/api/dashboard/catalog' && url.searchParams.get('leaf') === 'cancel', async route => { await answered; await route.continue() })
    const refreshing = page.waitForRequest(request => new URL(request.url()).searchParams.get('leaf') === 'cancel')
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
    await refreshing
    await cancel.click()
    await expect(page).toHaveURL(url => url.pathname === `${path}/reservation/${added}`)
    await expect(details.getByText(/cancelled/i).first()).toBeVisible()
    const cancelledRead = await page.request.get(`/api/dashboard/bookings/${added}`, { params: { org: tenant.slug } })
    expect(cancelledRead.status(), await cancelledRead.text()).toBe(200)
    expect((await cancelledRead.json() as { booking: { status: string } }).booking.status).toBe('cancelled')
    expect(missing).toEqual([])
    added = undefined
  } finally {
    try {
      if (added) {
        const read = await page.request.get(`/api/dashboard/bookings/${added}`, { params: { org: tenant.slug } })
        expect(read.status(), await read.text()).toBe(200)
        const { booking } = await read.json() as { booking: { version: number } }
        const cancelled = await page.request.post(`/api/dashboard/bookings/${added}/cancel`, { params: { org: tenant.slug }, data: { version: booking.version } })
        expect(cancelled.status(), await cancelled.text()).toBe(200)
      }
    } finally { await release() }
  }
})

test('a home’s calendar link opens All Homes at that home, whose night opens its price and returns', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-60']
  if (!home) throw new Error('The lodging fixture is missing a home past the first page')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const today = tenant.seedDay
  const response = await page.request.get('/api/dashboard/bookings/calendar', { params: {
    org: tenant.slug, view: 'all_homes', unit: 'nights', product_id: home.id, from: today, to: addLocalDays(today, 45),
  } })
  expect(response.status(), await response.text()).toBe(200)
  const calendar = homeCalendarWindowSchema.parse(await response.json())
  const night = calendar.homes[0]?.nights.find(item => item.date > today && item.available)
  if (!night) throw new Error('The lodging fixture is missing an open night')
  const path = `/dashboard/${tenant.slug}/calendar`
  await page.setViewportSize(EVIDENCE_PHONE)
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page, `/dashboard/${tenant.slug}/products/${home.id}/availability`)
  await page.getByTestId('catalog-open-nightly-calendar').click()
  await expect(page).toHaveURL(url => url.pathname === path && url.searchParams.get('view') === 'homes' && url.searchParams.get('product_id') === home.id)
  await expect(page.getByTestId('calendar-home-' + home.id)).toBeInViewport({ ratio: 1 })
  await saveDashboardFixesEvidence(page, testInfo, 'calendar-opened-at-home.png')
  // The address the apps open a home at names no view, and opens All Homes at that home as well.
  await open(page, `${path}?${new URLSearchParams({ product_id: home.id })}`)
  await expect(page.getByTestId('calendar-home-' + home.id)).toBeInViewport({ ratio: 1 })
  // A link that names another month opens at that home on the month's first night.
  const month = addLocalDays(today.slice(0, 7) + '-01', 40).slice(0, 7)
  await open(page, `${path}?${new URLSearchParams({ view: 'homes', product_id: home.id, month })}`)
  await expect(page.getByTestId('calendar-home-' + home.id)).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId(`calendar-day-${month}-01`)).toBeInViewport({ ratio: 1 })

  // One read opens the dated sheet and supplies both editors, even for a home beyond the first page.
  await open(page, `${path}?${new URLSearchParams({ view: 'homes', product_id: home.id, date: night.date })}`)
  await page.getByTestId(`night-${home.id}-${night.date}`).click()
  const nightReads: URL[] = []
  const countRead = (request: import('@playwright/test').Request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/dashboard/stay-homes/nights' && request.method() === 'GET') nightReads.push(url)
  }
  page.on('request', countRead)
  const selection = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/stay-homes/nights' && response.request().method() === 'GET')
  await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
  const nights = page.locator('#dashboard-panel-stay-nights')
  const title = formatCalendarRange(night.date, night.date, 'en', tenant.seedDay)
  await expect(nights.getByRole('heading', { name: title, exact: true })).toBeVisible()
  const opened = await selection
  expect(opened.status()).toBe(200)
  const summary = catalogScreenDocumentSchema.parse(await opened.json())
  const editors = Object.entries(summary.documents!)
  expect(editors.map(([key, document]) => {
    const query = new URL(key, baseURL).searchParams
    return [query.get('concern'), query.get('from'), query.get('to'), catalogScreenDocumentSchema.parse(document).fields[0]!.key]
  })).toEqual([['price', night.date, addLocalDays(night.date, 1), 'price_minor'], ['minimum', night.date, addLocalDays(night.date, 1), 'min_stay_arrival']])
  await expect(nights.getByRole('radio', { name: 'Available', exact: true })).toBeChecked()
  await expect(nights.getByRole('radio', { name: 'Unavailable', exact: true })).not.toBeChecked()
  await expect(nights.locator('[data-testid^="catalog-"]:is([role="link"], a)')).toHaveText([/^Price per night/, /^Custom settings$/])
  // The home, the last of the list, is whole above the sheet that edits its nights.
  await expect.poll(async () => {
    const [row, sheet] = await Promise.all([page.getByTestId('calendar-home-' + home.id).boundingBox(), nights.boundingBox()])
    return row!.y + row!.height <= sheet!.y
  }).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('calendar-selected-night-375.png') })
  page.off('request', countRead)
  expect(nightReads.map(({ searchParams }) => [searchParams.get('concern'), searchParams.get('from'), searchParams.get('to')])).toEqual([[null, night.date, addLocalDays(night.date, 1)]])
  // The price is already on screen while the normal freshness check is still in flight.
  const setting = page.locator('#dashboard-panel-stay-night-setting')
  const held = Promise.withResolvers<undefined>()
  const pricePath = new URL(editors[0]![0], baseURL).href
  await page.route(pricePath, async route => { await held.promise; await route.continue() }, { times: 1 })
  const fresh = page.waitForResponse(pricePath)
  try {
    await nights.getByTestId('catalog-night-price').click()
    await expect(setting.getByRole('heading', { name: 'Nightly price for selected dates', exact: true })).toBeVisible()
    const currency = calendar.homes[0]!.home.currency
    await expect(setting.getByRole('textbox', { name: `Nightly price (${currency})`, exact: true })).toHaveValue(
      night.price_minor === null ? '' : minorAmountToMajor(night.price_minor, currency))
  } finally { held.resolve(undefined) }
  expect((await fresh).status()).toBe(200)
  await setting.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(nights.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await expect(page).toHaveURL(url => url.pathname === `${path}/nights` && url.searchParams.get('from') === night.date && url.searchParams.get('to') === addLocalDays(night.date, 1))
  // The sheet's + adds a stay at that home on those nights, both already filled in.
  const addStay = nights.getByRole('link', { name: 'Add stay', exact: true })
  await page.setViewportSize(WIDE)
  await expect(addStay).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('calendar-selected-night-wide.png') })
  await page.setViewportSize(EVIDENCE_PHONE)
  await addStay.click()
  await expect(page).toHaveURL(url => url.pathname === `${path}/stays/new`)
  const stay = page.locator('#dashboard-panel-new-stay')
  await expect(stay.getByRole('heading', { name: 'New stay', exact: true })).toBeVisible()
  await expect(stay.getByRole('textbox', { name: 'Home', exact: true })).toHaveValue('Cabin 60')
  const day = (date: string) => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
  await expect(stay.getByRole('button', { name: 'Check-in', exact: true })).toHaveText(day(night.date))
  await expect(stay.getByRole('button', { name: 'Checkout', exact: true })).toHaveText(day(addLocalDays(night.date, 1)))
})

test('All Homes opens two homes\' selected nights as a summary whose price, minimum and reset screens each write both homes in one request', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  try {
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const homes = ['cabin-03', 'cabin-04'].map(key => tenant.products[key] ?? (() => { throw new Error(`The lodging fixture is missing ${key}`) })())
  const ids = homes.map(home => home.id)
  const read = async (window: { from: string; to: string }) => {
    const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { org: tenant.slug, unit: 'nights', product_ids: JSON.stringify(ids), ...window } })
    expect(response.status(), await response.text()).toBe(200)
    return homeCalendarSelectionSchema.parse(await response.json()).homes
  }
  // A night both homes leave open, after today in both homes' timezones.
  const first = (await read({ from: addLocalDays(tenant.seedDay, 2), to: addLocalDays(tenant.seedDay, 40) }))
  const night = first[0]!.nights.find(candidate => first.every(row => row.nights.find(other => other.date === candidate.date && !other.booking_id && other.available && other.source !== 'host')))
  if (!night) throw new Error('The lodging fixture has no night open at both homes')
  const window = { from: night.date, to: addLocalDays(night.date, 1) }
  const before = (await read(window)).map(row => ({ id: row.home.product_id, night: row.nights[0]! }))
  const digits = first[0]!.currency_fraction_digits
  const price = 210
  const today = tenant.seedDay
  const selectedTitle = formatCalendarRange(night.date, night.date, 'en', today)
  const edited = async () => Object.fromEntries((await read(window)).map(row => [row.home.product_id, { price_minor: row.nights[0]!.price_minor, min_stay_arrival: row.nights[0]!.min_stay_arrival, source: row.nights[0]!.source }]))
  try {
    await page.setViewportSize(WIDE)
    const path = `/dashboard/${tenant.slug}/calendar`
    const grid = page.getByTestId('all-homes-grid')
    const home = first[0]!.home
    const homeToday = localDateAt(new Date(), home.timezone)
    const yesterday = addLocalDays(homeToday, -1)
    await open(page, `${path}?date=${yesterday}`)
    const pastNight = grid.getByTestId(`night-${home.product_id}-${yesterday}`)
    await expect(pastNight).toBeInViewport()
    await expect(pastNight).toContainText(/\d/)
    await expect(pastNight).toBeDisabled()
    const nextNight = grid.getByTestId(`night-${home.product_id}-${addLocalDays(homeToday, 1)}`)
    await expect(nextNight).toBeInViewport()
    await expect(nextNight).toBeEnabled()

    await open(page, `${path}?date=${night.date}`)
    const cells = ids.map(id => grid.getByTestId(`night-${id}-${night.date}`))
    const start = cells[0]!
    await start.click()
    await start.press('Shift+ArrowDown')
    await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/calendar/nights` && url.searchParams.get('product_ids') === JSON.stringify(ids) && url.searchParams.get('from') === night.date)
    // The nights open in the panel beside the grid, which keeps the calendar's own query and stays on screen.
    await expect(page).toHaveURL(url => url.searchParams.get('date') === night.date)
    const summary = page.locator('#dashboard-panel-stay-nights')
    await expect(summary.getByRole('heading', { name: selectedTitle, exact: true })).toBeVisible()
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('aria-selected', 'true')
    const [beside, panel] = await Promise.all([grid.boundingBox(), summary.boundingBox()])
    expect(panel!.x).toBeGreaterThan(beside!.x)
    expect(panel!.y).toBeLessThan(beside!.y)
    await expect(summary.getByTestId('catalog-night-price')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-selected-nights-wide.png') })
    // Back leaves the panel for the grid as it was before the panel opened, its selection still drawn; forward opens it again.
    await page.goBack()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/calendar` && !url.searchParams.has('product_ids'))
    await expect(start).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: 'Edit selected nights', exact: true })).toBeVisible()
    await page.goForward()
    await expect(summary.getByRole('heading', { name: selectedTitle, exact: true })).toBeVisible()
    // ✕ and ✓ each close or open both homes' nights in one write.
    const available = async () => (await read(window)).map(row => row.nights[0]!.available)
    await expect(summary.getByRole('radio', { name: 'Available', exact: true })).toBeChecked()
    await summary.getByRole('radio', { name: 'Unavailable', exact: true }).click()
    await expect(summary.getByRole('radio', { name: 'Unavailable', exact: true })).toBeChecked()
    expect(await available()).toEqual([false, false])
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(url => url.pathname === path && url.searchParams.get('date') === night.date)
    const blocked = /, Blocked(?:,|$)/
    for (const cell of cells) {
      await expect(cell).toBeInViewport()
      await expect(cell).toHaveAccessibleName(blocked)
    }
    await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
    await expect(summary.getByRole('radio', { name: 'Unavailable', exact: true })).toBeChecked()
    await summary.getByRole('radio', { name: 'Available', exact: true }).click()
    await expect(summary.getByRole('radio', { name: 'Available', exact: true })).toBeChecked()
    expect(await available()).toEqual([true, true])
    for (const cell of cells) {
      const openNight = cell.and(grid.getByRole('button', { disabled: false }))
      await expect(openNight).toBeInViewport()
      await expect(openNight).not.toHaveAccessibleName(blocked)
    }
    // The price card opens its own screen; a save writes both homes and returns to the summary.
    const [gridDocument, summaryDocument] = resolveDashboardLevels(page.url()).map(level => level.documentPath)
    const priceCard = summary.getByTestId('catalog-night-price')
    // Leave a second tab on the original selection while the first changes both prices.
    const earlier = await page.context().newPage()
    await open(earlier, page.url())
    const earlierCard = earlier.getByTestId('catalog-night-price')
    await expect(earlierCard).toHaveText(await priceCard.allTextContents())
    await priceCard.click()
    const setting = page.locator('#dashboard-panel-stay-night-setting')
    await expect(setting.getByRole('heading', { name: 'Nightly price for selected dates', exact: true })).toBeVisible()
    // The homes' currency is part of the price field's name.
    const priceField = setting.getByRole('textbox', { name: 'Nightly price (THB)', exact: true })
    const originalPrice = await priceField.inputValue()
    await priceField.fill(String(price))
    // A refused save says why in the panel and leaves the grid as it was.
    await page.route('**/api/dashboard/stay-homes/nights?*', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ message: 'These nights could not be saved' }) }) : route.fallback())
    const cell = await start.textContent()
    await setting.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(setting.getByText('These nights could not be saved')).toBeVisible()
    await expect(start).toHaveText(cell!)
    await page.unroute('**/api/dashboard/stay-homes/nights?*')
    const nightsEndpoint = '/api/dashboard/stay-homes/nights'
    const savedMinor = price * 10 ** digits
    const savedPrice = formatMinorAmount(savedMinor, home.currency, 'en', 'omit_whole_fraction')
    const refreshPath = `${summaryDocument}&include_calendar=true`
    const requests: string[] = []
    const seen = (request: import('@playwright/test').Request) => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/api/dashboard/') || url.pathname === '/api/account/organizations') {
        requests.push(`${request.method()} ${url.pathname}${url.search}`)
      }
    }
    page.on('request', seen)
    try {
      const saved = page.waitForResponse(response => new URL(response.url()).pathname === nightsEndpoint && response.request().method() === 'POST')
      const refreshed = page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith(refreshPath))
      await setting.getByRole('button', { name: 'Save', exact: true }).click()
      const receipt = await saved
      expect(receipt.status()).toBe(200)
      expect(await receipt.json()).toEqual({ airbnb_unsynced: [], homes: ids.map(product_id => ({ product_id, channel_push: null })) })
      const refresh = await refreshed
      expect(refresh.status()).toBe(200)
      expect(refresh.headers()['x-d1-round-trip-count']).toBe('1')
      expect(refresh.headers()['x-d1-batch-count']).toBe('1')
      const { documents, refusals } = await refresh.json()
      expect(refusals).toEqual({})
      expect(Object.keys(documents).sort()).toEqual([summaryDocument, gridDocument].sort())
      const operation = catalogScreenDocumentSchema.parse(documents[gridDocument!]).business_calendar?.operation
      const refreshedHomes = operation?.scope?.all_homes_window.homes
      expect(ids.map(id => refreshedHomes?.find(row => row.home.product_id === id)?.nights.find(row => row.date === night.date)?.price_minor))
        .toEqual(ids.map(() => savedMinor))
      expect(catalogScreenDocumentSchema.parse(documents[summaryDocument!]).rows.find(row => row.id === 'night-price')?.value).toBe(savedPrice)
      await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/calendar/nights`)
      await expect(start).toContainText(String(price))
      for (const cell of cells) await expect(cell.getByText(savedPrice, { exact: true })).toBeVisible()
      await expect(priceCard.getByText(savedPrice, { exact: true })).toBeVisible()
      // The summary schedules read-ahead after two frames and an idle callback. Let it start before counting.
      await page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => requestIdleCallback(() => resolve())))
      }))
    } finally {
      page.off('request', seen)
    }
    expect(requests.sort()).toEqual([
      `POST ${nightsEndpoint}?${new URLSearchParams({ org: tenant.slug })}`,
      `GET ${refreshPath}`,
    ].sort())
    await page.screenshot({ path: testInfo.outputPath('calendar-selected-nights-saved.png') })
    const updatedPrice = minorAmountToMajor(price * 10 ** digits, home.currency)
    expect(originalPrice).not.toBe(updatedPrice)
    await earlierCard.click()
    await expect(earlier.getByRole('textbox', { name: 'Nightly price (THB)', exact: true })).toHaveValue(updatedPrice)
    await earlier.close()
    await priceCard.click()
    await expect(priceField).toHaveValue(updatedPrice)
    await setting.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(priceCard.getByText(savedPrice, { exact: true })).toBeVisible()
    await summary.getByTestId('catalog-custom').click()
    await setting.getByTestId('catalog-minimum').click()
    await setting.getByRole('radio', { name: '3 nights', exact: true }).click()
    const minimum = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/stay-homes/nights' && response.request().method() === 'POST')
    await setting.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await minimum).status()).toBe(200)
    await summary.getByTestId('catalog-custom').click()
    await expect(setting.getByTestId('catalog-minimum')).toContainText('3 nights')
    await setting.getByRole('button', { name: 'Done', exact: true }).click()
    await page.setViewportSize(EVIDENCE_PHONE)
    // The next 17 December: the title names its year unless it is the home's own current one.
    const ranged = Number(today.slice(0, 4)) + (today.slice(5) < '12-17' ? 0 : 1)
    const year = today.startsWith(String(ranged)) ? { en: '', fr: '' } : { en: `, ${ranged}`, fr: ` ${ranged}` }
    for (const [locale, expected] of [['en', 'Dec 17 – Dec 19' + year.en], ['fr', '17 déc. – 19 déc.' + year.fr]] as const) {
      await page.context().addCookies([{ name: 'blawby-language', value: locale, url: baseURL! }])
      await open(page, `/dashboard/${tenant.slug}/calendar/nights?${new URLSearchParams({ product_ids: JSON.stringify([ids[0]]), from: `${ranged}-12-17`, to: `${ranged}-12-20` })}`)
      await expect(page.locator('#dashboard-panel-stay-nights').getByRole('link', { name: expected, exact: true })).toBeVisible()
      await expect(page.getByTestId(`calendar-day-${ranged}-12-17`)).toBeInViewport()
      await page.screenshot({ path: testInfo.outputPath(`calendar-range-${locale}-375.png`) })
    }
    await page.context().addCookies([{ name: 'blawby-language', value: 'en', url: baseURL! }])
    await page.setViewportSize(WIDE)
    await open(page, `/dashboard/${tenant.slug}/calendar/nights?${new URLSearchParams({ product_ids: JSON.stringify(ids), from: window.from, to: window.to, date: night.date })}`)
    // Read back through the nights route the iOS app reads, for both homes.
    const after = await edited()
    for (const id of ids) expect(after[id]).toEqual({ price_minor: price * 10 ** digits, min_stay_arrival: 3, source: 'host' })

    await summary.getByTestId('catalog-custom').click()
    await expect(setting.getByTestId('catalog-minimum')).toContainText('Minimum nights')
    await page.setViewportSize(EVIDENCE_PHONE)
    await page.screenshot({ path: testInfo.outputPath('calendar-95-airbnb-day-custom-settings-375.png') })
    await page.setViewportSize(WIDE)
    // Escape closes the topmost layer only: the confirmation goes, the panel under it stays, and focus is back on Reset.
    // The night panel is a dialog too, with a Reset of the same name: the confirmation is the modal one.
    const confirmation = page.locator('[aria-modal="true"]')
    await setting.getByTestId('catalog-reset').click()
    await expect(confirmation).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(confirmation).toHaveCount(0)
    await expect(setting.getByRole('heading', { name: 'Custom settings', exact: true })).toBeVisible()
    await expect(setting.getByTestId('catalog-reset')).toBeFocused()
    await setting.getByTestId('catalog-reset').click()
    let releaseReset!: () => void
    const resetPending = new Promise<void>(resolve => { releaseReset = resolve })
    const holdReset = async (route: Route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const response = await route.fetch()
      await resetPending
      await route.fulfill({ response })
    }
    await page.route('**/api/dashboard/stay-homes/nights?*', holdReset)
    try {
      await page.getByRole('dialog').getByRole('button', { name: 'Reset all night settings', exact: true }).click()
      await expect(confirmation).toHaveCount(0)
      await expect(setting.getByTestId('catalog-reset')).toBeDisabled()
    } finally {
      releaseReset()
    }
    await expect.poll(async () => JSON.stringify(await edited())).toBe(JSON.stringify(Object.fromEntries(before.map(entry => [entry.id, { price_minor: before.find(other => other.id === entry.id)!.night.price_minor, min_stay_arrival: entry.night.min_stay_arrival, source: entry.night.source }]))))
    await page.unroute('**/api/dashboard/stay-homes/nights?*', holdReset)
    // Once the confirmation has closed, Escape closes the panel to the calendar as it was, the selection still drawn, and focus is back in the grid.
    await expect(page.locator('[aria-modal="true"]')).toHaveCount(0)
    // Reset regains focus when the write finishes and the control is enabled again.
    await expect(setting.getByTestId('catalog-reset')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/calendar` && url.searchParams.get('date') === night.date && !url.searchParams.has('product_ids') && !url.searchParams.has('from'))
    await expect(start).toHaveAttribute('aria-selected', 'true')
    await expect(start).toBeFocused()
    // A link to the selected nights draws them in the grid beside the panel.
    await open(page, `/dashboard/${tenant.slug}/calendar/nights?${new URLSearchParams({ date: night.date, from: night.date, to: window.to, product_ids: JSON.stringify(ids) })}`)
    await expect(summary.getByRole('heading', { name: selectedTitle, exact: true })).toBeVisible()
    await expect(start).toHaveAttribute('aria-selected', 'true')
    await expect(grid.getByTestId(`night-${ids[1]}-${night.date}`)).toHaveAttribute('aria-selected', 'true')
  } finally {
    // The fixture's nights return to what they were before the journey.
    for (const id of ids) {
      const response = await page.request.put(`/api/dashboard/stay-homes/${id}/nights`, { params: { org: tenant.slug }, data: { ...window, reset: true } })
      expect(response.status(), await response.text()).toBe(200)
    }
    expect(await edited()).toEqual(Object.fromEntries(before.map(entry => [entry.id, { price_minor: entry.night.price_minor, min_stay_arrival: entry.night.min_stay_arrival, source: entry.night.source }])))
  }
  } finally { await release() }
})

test('Places blocks a day at two places through the keyboard range, one form and one write', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('restaurant')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  try {
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  // A location choice carries its picture whether or not the view reads the agenda: Places does not, Month does.
  const filterImages = async (view: string) => {
    const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path: `/dashboard/${tenant.slug}/calendar?view=${view}` } })
    expect(response.status(), await response.text()).toBe(200)
    return catalogScreenDocumentSchema.parse(await response.json()).business_calendar?.location_filter?.choices.map(({ value, image }) => ({ value, image: image ?? null }))
  }
  const placeImages = await filterImages('places')
  expect(placeImages?.find(choice => choice.value === tenant.locations.brooklyn!.id)?.image).toEqual(expect.any(String))
  expect(placeImages).toEqual(await filterImages('month'))
  const today = localDateAt(new Date(), tenant.timezone)
  const read = async (from: string, to: string) => {
    const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { org: tenant.slug, from, to, unit: 'slot' } })
    expect(response.status(), await response.text()).toBe(200)
    return placesCalendarWindowSchema.parse(await response.json()).places
  }
  // The grid's first two places sit side by side (the restaurant's table location, then its first offering); pick a day both leave open.
  const window = await read(addLocalDays(today, 3), addLocalDays(today, 17))
  const [first, second] = window
  if (!first || !second) throw new Error('The restaurant fixture needs two places in the places grid')
  const day = first.days.find(candidate => !candidate.closed && !candidate.held && second.days.some(other => other.date === candidate.date && !other.closed && !other.held))?.date
  if (!day) throw new Error('The restaurant fixture has no day open at both places')
  const places = [first.place, second.place]
  const ids = places.map(place => place.id)
  const states = async () => Object.fromEntries((await read(day, addLocalDays(day, 1))).filter(entry => ids.includes(entry.place.id)).map(entry => [entry.place.id, entry.days[0]!.closed]))
  try {
    await page.setViewportSize(WIDE)
    await open(page, `/dashboard/${tenant.slug}/calendar?${new URLSearchParams({ view: 'places', from: addLocalDays(today, 3) })}`)
    const cell = page.getByTestId('places-grid').getByTestId(`place-${places[0]!.kind}:${ids[0]}-${day}`)
    await cell.click()
    await cell.press('Shift+ArrowDown')
    await page.getByRole('button', { name: 'Edit selected nights', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}/calendar/dates` && url.searchParams.get('places') === places.map(place => `${place.kind}:${place.id}`).join(',') && url.searchParams.get('from') === day)
    const form = page.locator('#dashboard-panel-place-dates')
    await form.getByRole('radio', { name: /^Block /u }).click()
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/places/dates' && response.request().method() === 'POST')
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await saved).status()).toBe(200)
    // Read back through the window the grid reads, for both places.
    expect(await states()).toEqual({ [ids[0]!]: true, [ids[1]!]: true })
  } finally {
    // The fixture's places return to the day being open.
    for (const place of places) {
      const response = await page.request.put(`/api/dashboard/places/${place.kind}/${place.id}/dates`, { params: { org: tenant.slug }, data: { from: day, to: addLocalDays(day, 1), closed: false } })
      expect(response.status(), await response.text()).toBe(200)
    }
    expect(await states()).toEqual({ [ids[0]!]: false, [ids[1]!]: false })
  }
  } finally { await release() }
})

test('A scheduled time is created, edited and cancelled through its form and read back through the sessions API', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('experience')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  try {
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const product = tenant.products['wheel-class'] ?? (() => { throw new Error('The experience fixture is missing the wheel class') })()
  const location = tenant.locations['ao-nang'] ?? (() => { throw new Error('The experience fixture is missing Ao Nang') })()
  // An hour no weekly schedule offers, two months out, so the journey owns the time it creates.
  const date = addLocalDays(localDateAt(new Date(), location.timezone), 60)
  const instant = (time: string) => localDateTimeToInstant(date, time, location.timezone).toISOString()
  const read = async () => {
    const response = await page.request.get(`/api/editor/organizations/${tenant.organizationId}/products/${product.id}/sessions`, { params: { from: `${addLocalDays(date, -1)}T00:00:00.000Z`, to: `${addLocalDays(date, 2)}T00:00:00.000Z` } })
    expect(response.status(), await response.text()).toBe(200)
    const { sessions } = await response.json() as { sessions: Array<{ id: string; starts_at: string; ends_at: string; capacity: number | null; status: string; location_id: string | null }> }
    return sessions.filter(session => session.starts_at === instant('03:15'))
  }
  const query = new URLSearchParams({ product_id: product.id, location_id: location.id, date })
  // A new time is added to the calendar; a saved one is saved.
  const saveForm = async (label: 'Add to calendar' | 'Save') => {
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/sessions/form' && response.request().method() === 'POST')
    await page.locator('#dashboard-panel-calendar-session').getByRole('button', { name: label, exact: true }).click()
    expect((await saved).status()).toBe(200)
  }
  await page.setViewportSize(WIDE)
  const newSession = `/dashboard/${tenant.slug}/calendar/sessions/new`
  const form = page.locator('#dashboard-panel-calendar-session')
  await open(page, `${newSession}?${new URLSearchParams({ product_id: product.id })}`)
  await expect(form.getByRole('heading', { name: 'Add availability', exact: true })).toBeVisible()
  await open(page, `${newSession}?${query}`)
  await expect(form.getByRole('heading', { name: 'Add availability', exact: true })).toBeVisible()
  await form.getByRole('button', { name: 'Starts', exact: true }).click()
  // The month and the times float over the form, outside its pane.
  await page.getByTestId('time-03:15').click()
  await form.getByRole('button', { name: 'Ends', exact: true }).click()
  await page.getByTestId('time-04:45').click()
  await form.getByRole('spinbutton', { name: 'Guest limit', exact: true }).fill('5')
  await saveForm('Add to calendar')
  // An earlier run's cancelled record at this time stays; the one this journey made is the scheduled one.
  const created = (await read()).find(session => session.status === 'scheduled' && session.location_id === location.id)
  expect(created).toMatchObject({ starts_at: instant('03:15'), ends_at: instant('04:45'), capacity: 5, status: 'scheduled', location_id: location.id })

  // A saved time opened without a place in its address still names its own place.
  await open(page, `/dashboard/${tenant.slug}/calendar/sessions/${created!.id}?${new URLSearchParams({ product_id: product.id, date })}`)
  await expect(form.getByRole('heading', { name: 'Edit availability', exact: true })).toBeVisible()
  await expect(form.getByText(location.title, { exact: true })).toBeVisible()
  await open(page, `/dashboard/${tenant.slug}/calendar/sessions/${created!.id}?${query}`)
  await expect(form.getByRole('heading', { name: 'Edit availability', exact: true })).toBeVisible()
  await expect(form.getByText(location.title, { exact: true })).toBeVisible()
  await form.getByRole('button', { name: 'Ends', exact: true }).click()
  await page.getByTestId('time-05:00').click()
  await form.getByRole('spinbutton', { name: 'Guest limit', exact: true }).fill('6')
  await saveForm('Save')
  expect((await read()).filter(session => session.id === created!.id)).toMatchObject([{ id: created!.id, starts_at: instant('03:15'), ends_at: instant('05:00'), capacity: 6, status: 'scheduled' }])

  // A scheduled time is cancelled, not deleted: nothing in the product removes one.
  await open(page, `/dashboard/${tenant.slug}/calendar/sessions/${created!.id}?${query}`)
  await form.getByRole('radio', { name: 'Cancelled', exact: true }).click()
  await saveForm('Save')
  const sessions = await read()
  expect(sessions.filter(session => session.id === created!.id)).toMatchObject([{ id: created!.id, ends_at: instant('05:00'), capacity: 6, status: 'cancelled' }])

  // The cancelled 03:15 time keeps its place before the fixture's scheduled 11:00 time on the phone.
  const cancelled = sessions.filter(session => session.status === 'cancelled').length
  const month = `/dashboard/${tenant.slug}/calendar?${new URLSearchParams({ product_id: product.id, location_id: location.id, view: 'month', month: date.slice(0, 7) })}`
  await page.setViewportSize(PHONE)
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page, month)
  const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path: month } })
  expect(response.status()).toBe(200)
  const { date_grid: grid, presentation } = catalogScreenDocumentSchema.parse(await response.json())
  expect(grid?.months.flatMap(group => group.days).find(day => day.date === date && day.in_month)?.cancelled_entry_indexes)
    .toEqual(Array.from({ length: cancelled }, (_, index) => index))
  await expect.poll(() => page.getByTestId(`day-${date}`).first().evaluate((cell, { theme, cancelled }) => {
    const sample = document.createElement('span')
    cell.append(sample)
    const expected = [...Array<string>(cancelled).fill(theme.border), theme.accent].map(color => {
      sample.style.color = color
      return getComputedStyle(sample).color
    })
    sample.remove()
    const actual = [...cell.querySelectorAll('div')].map(node => getComputedStyle(node))
      .filter(style => style.width === '6px' && style.height === '6px' && style.borderRadius === '3px')
      .map(style => style.backgroundColor)
    return actual.length === expected.length && actual.every((color, index) => color === expected[index])
  }, { theme: presentation.light, cancelled })).toBe(true)
  } finally { await release() }
})

test.describe('dashboard pane hierarchy', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!)
  })

  test('The team opens a member, changes their role, and restores it', async ({ page, baseURL }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      const memberId = tenant.memberIds['user-e2e-demo-role-owner']!
      const roleOf = async () => {
        const roster = await page.request.get(`${baseURL}/api/auth/organization/list-members`, { params: { organizationId: tenant.organizationId, limit: 100 } })
        expect(roster.status()).toBe(200)
        return (await roster.json() as { members: Array<{ id: string; role: string }> }).members.find(member => member.id === memberId)!.role
      }
      expect(await roleOf()).toBe('owner')
      await page.setViewportSize(WIDE)
      const change = async (add: RegExp, remove: RegExp) => {
        await open(page, `/dashboard/${tenant.slug}/team`)
        await page.getByRole('link', { name: /E2E Demo Role Owner/ }).click()
        const roleRow = page.getByTestId('catalog-role').filter({ visible: true })
        await expect(roleRow.getByText('Role', { exact: true })).toBeVisible()
        if (add.source === '^Admin') {
          await page.setViewportSize(EVIDENCE_PHONE)
          await captureWholePage(page, testInfo.outputPath('menu-parity-team-member-375.png'))
          await page.setViewportSize(WIDE)
        }
        await roleRow.click()
        const save = page.getByTestId('catalog-save')
        await expect(save).toBeDisabled()
        if (add.source === '^Admin') {
          await page.setViewportSize(EVIDENCE_PHONE)
          await expect(page.getByRole('checkbox', { name: remove })).toBeVisible()
          await captureWholePage(page, testInfo.outputPath('menu-parity-team-role-375.png'))
          await page.setViewportSize(WIDE)
        }
        await page.getByRole('checkbox', { name: add }).click()
        await page.getByRole('checkbox', { name: remove }).click()
        await page.getByTestId('catalog-save').click()
        await expect(page).toHaveURL(new RegExp(`/team/${memberId}$`))
      }
      try {
        await change(/^Admin/, /^Owner/)
        expect(await roleOf()).toBe('admin')
      } finally {
        if (await roleOf() !== 'owner') await change(/^Owner/, /^Admin/)
      }
      expect(await roleOf()).toBe('owner')
    } finally { await release() }
  })

  test('Account links open the same notification controls in the browser and the signed document', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE)
    const read = async (endpoint: string) => {
      const result = await page.request.get(endpoint)
      expect(result.status(), await result.text()).toBe(200)
      expect(result.headers()['x-d1-batch-count']).toBe('1')
      return await result.json() as CatalogScreenDocument
    }
    const account = await read(`/api/account/screen?${new URLSearchParams({ path: ACCOUNT_SETTINGS_DESTINATION.to })}`)
    const notifications = account.rows.find(row => row.id === 'notifications')
    if (!notifications?.document || !notifications.to) throw new Error('Account did not publish its Notifications document')
    const index = await read(notifications.document.endpoint)
    const security = index.rows.find(row => row.id === 'account_security')
    if (!security?.document || !security.to) throw new Error('Notifications did not publish its Account and security document')
    const category = await read(security.document.endpoint)
    expect(category.fields.map(field => field.key)).toEqual(['email', 'whatsapp', 'push'])
    const stored = await page.request.get('/api/user/notification-preferences')
    expect(stored.status()).toBe(200)
    const { preferences } = await stored.json() as { preferences: Record<string, { email: boolean; whatsapp: boolean; push: boolean }> }
    const settings = Object.values(preferences)
    expect(settings).toHaveLength(8)
    const channels = ['email', 'whatsapp', 'push'] as const
    const disabled = channels.filter(channel => settings.every(setting => !setting[channel]))
    const names = { email: 'Email', whatsapp: 'WhatsApp', push: 'Push' }
    const expectedSummary = settings.every(setting => channels.every(channel => setting[channel])) ? 'All on'
      : disabled.length ? `${new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(disabled.map(channel => names[channel]))} off`
        : `${settings.filter(setting => channels.some(channel => setting[channel])).length} of ${settings.length} on`
    expect(notifications.summary).toBe(expectedSummary)
    await page.setViewportSize({ width: 375, height: 844 })
    await open(page, ACCOUNT_SETTINGS_DESTINATION.to)
    await expect(page.getByTestId(`catalog-${notifications.id}`)).toContainText(notifications.summary!)
    await page.screenshot({ path: testInfo.outputPath('notification-summary-375.png') })

    await open(page, ACCOUNT_SETTINGS_DESTINATION.to)
    await page.getByTestId(`catalog-${notifications.id}`).click()
    await page.getByTestId(`catalog-${security.id}`).click()
    const leaf = page.locator('[id="dashboard-panel-account-notification-category"]')
    await expect(leaf.getByRole('heading', { name: category.title })).toBeVisible()
    for (const field of category.fields) {
      const control = leaf.getByRole('switch', { name: field.label })
      await expect(control).toBeChecked({ checked: field.value === 'true' })
      if (field.disabled) await expect(control).toBeDisabled()
      else await expect(control).toBeEnabled()
    }
  })

  test('a law firm’s website booking screen offers its consultation choices, and Blawby’s own, a contact form, has none', async ({ page }) => {
    const organizations = await page.request.get('/api/auth/organization/list')
    expect(organizations.status(), await organizations.text()).toBe(200)
    const platform = ((await organizations.json()) as Array<{ id: string; slug: string }>).find(row => row.id === seed().platformOrganizationId)
    expect(platform).toBeDefined()
    if (!platform) throw new Error('The seeded platform workspace was not returned')
    await page.setViewportSize(WIDE)
    for (const [slug, legal] of [[platform.slug, false], [seededTenant('legal').slug, true]] as const) {
      const response = await page.request.get(`/api/dashboard/settings?org=${slug}&view=website`)
      expect(response.status(), await response.text()).toBe(200)
      const { settings } = await response.json()
      expect(settings.display.booking_title).toBe(legal ? 'Consultation settings' : 'Contact form')
      if (legal) expect(settings.consultation_choices.length).toBeGreaterThan(0)
      else expect(settings.consultation_choices).toBeNull()
      await open(page, `/dashboard/${slug}/website/booking`)
      const panel = page.locator('[id$="organization-website-booking"]')
      await expect(panel.getByRole('heading', { name: settings.display.booking_title, exact: true })).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Save', exact: true })).toHaveCount(legal ? 1 : 0)
      await expect(panel.getByRole('radio')).toHaveCount(legal ? settings.consultation_choices.length : 0)
      await expect(panel.getByTestId('catalog-booking-intake-questions-link')).toHaveAttribute('href', `/dashboard/${slug}/website/inquiry-form`)
    }
  })

  test('a phone opens menu categories from the shared dish catalog without a second catalog read', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/products/menu`)
    const category = page.locator('a[href*="/products/menu/"]').filter({ hasText: 'Pizzas' }).first()
    await expect(category).toBeVisible()
    const catalogReads: string[] = []
    page.on('request', request => {
      if (new URL(request.url()).pathname === `/api/editor/organizations/${tenant.organizationId}/products`) catalogReads.push(request.url())
    })
    const started = Date.now()
    await category.click()
    const section = page.locator('#dashboard-panel-menu-section')
    await expect(section.getByRole('heading', { name: 'Pizzas', exact: true })).toBeVisible()
    await expect(section.getByRole('link').filter({ hasText: 'Margherita' })).toBeVisible()
    await expect(section.getByRole('link').filter({ hasText: 'Pepperoni' })).toBeVisible()
    expect(catalogReads).toEqual([])
    await testInfo.attach('menu-navigation-timing', { body: JSON.stringify({ viewport: PHONE, elapsed_ms: Date.now() - started, catalog_reads: catalogReads }), contentType: 'application/json' })

    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      await page.setViewportSize(WIDE)
      const brooklyn = tenant.locations.brooklyn!
      const west = tenant.locations['west-village']!
      const catalog = `/dashboard/${tenant.slug}/products`
      await open(page, catalog)
      const card = page.getByTestId(`selector-item-menu-${brooklyn.id}`)
      await expect(card).toContainText('3 sections')
      await open(page, `${catalog}/menu?location_id=${west.id}`)
      await expect(card).toContainText('3 sections')
      await captureWholePage(page, testInfo.outputPath('menu-parity-scoped-section-count-1280.png'))
    } finally { await release() }
  })

  test('a phone moves a dish through the initially opened Move dialog', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      const endpoint = `/api/editor/organizations/${tenant.organizationId}`
      const read = async () => {
        const response = await page.request.get(`${endpoint}/products?include=collections`)
        expect(response.status(), await response.text()).toBe(200)
        return response.json() as Promise<{ products: CatalogProduct[]; collections: Array<{ id: string; name: string }> }>
      }
      const members = (catalog: Awaited<ReturnType<typeof read>>, id: string) => catalog.products.flatMap(product => {
        const membership = product.collections.find(row => row.collection_id === id)
        return membership ? [{ id: product.id, order: membership.sort_order }] : []
      }).sort((a, b) => a.order - b.order).map(row => row.id)
      const before = await read()
      const source = before.collections.find(row => row.name === 'Pizzas')!
      const target = before.collections.find(row => row.name === 'Starters')!
      const dish = before.products.find(row => row.name === 'Margherita')!
      try {
        await page.setViewportSize(PHONE)
        await open(page, `/dashboard/${tenant.slug}/products/menu/${source.id}?kind=dish`)
        const section = page.locator('#dashboard-panel-menu-section')
        await section.getByTestId('list-editor-toggle').click()
        await section.getByRole('checkbox', { name: 'Margherita', exact: true }).check()
        await section.getByTestId('product-move-open').click()
        const dialog = page.getByRole('dialog', { name: 'Move item', exact: true })
        await dialog.getByRole('radio', { name: /Starters/ }).check()
        await dialog.getByRole('button', { name: 'Move', exact: true }).click()
        await expect(dialog).not.toBeVisible()
        const after = await read()
        expect(members(after, source.id)).toEqual(members(before, source.id).filter(id => id !== dish.id))
        expect(members(after, target.id)).toEqual([...members(before, target.id), dish.id])
      } finally {
        const current = await read()
        for (const collection of [source, target]) {
          const restored = await page.request.put(`${endpoint}/collections/${collection.id}/products`, { data: { product_ids: members(before, collection.id), expected_product_ids: members(current, collection.id) } })
          expect(restored.status(), await restored.text()).toBe(200)
        }
        const restored = await read()
        for (const collection of [source, target]) expect(members(restored, collection.id)).toEqual(members(before, collection.id))
      }
    } finally { await release() }
  })

  test('website settings leaves save through the settings operation and read back', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const read = async () => {
      const response = await page.request.get(`/api/dashboard/settings?org=${tenant.slug}`)
      expect(response.status(), await response.text()).toBe(200)
      return (await response.json() as { settings: { contact_email: string | null; announcement: { headline: string; enabled: boolean; description: string | null } | null; default_currency: string } }).settings
    }
    try {
      const before = await read()
      const brooklyn = tenant.locations.brooklyn!
      const place = `/dashboard/${tenant.slug}/locations/${brooklyn.slug}`
      const locationPath = `/api/dashboard/locations/${brooklyn.id}?org=${tenant.slug}`
      const locationOverview = async () => {
        const response = await page.request.get('/api/dashboard/locations', { params: { org: tenant.slug, view: 'editor', location_slug: brooklyn.slug } })
        expect(response.status(), await response.text()).toBe(200)
        return (await response.json() as { location: { location: { phone: string; email: string } } }).location.location
      }
      const savedLocation = await locationOverview()
      try {
        await page.setViewportSize(EVIDENCE_PHONE)
        await open(page, `/dashboard/${tenant.slug}/website/brand/contact`)
        const contact = page.locator('#dashboard-panel-organization-contact')
        await expect(contact.getByRole('textbox', { name: 'Contact email', exact: true })).toHaveAttribute('autocomplete', 'email')
        await saveDashboardFixesEvidence(page, testInfo, 'website-contact-375.png')
        await contact.getByRole('textbox', { name: 'Contact email', exact: true }).fill('settings-leaf@example.test')
        await contact.getByTestId('catalog-save').click()
        await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/brand`)
        expect((await read()).contact_email).toBe('settings-leaf@example.test')

        await open(page, `${place}/contact`)
        const locationContact = page.locator('#dashboard-panel-location-contact')
        expect(savedLocation.phone).toBe('+17185550148')
        await locationContact.getByRole('textbox', { name: 'Email', exact: true }).fill('location-contact@example.test')
        await locationContact.getByTestId('catalog-save').click()
        await expect(page).toHaveURL(place)
        expect(await locationOverview()).toMatchObject({ email: 'location-contact@example.test', phone: savedLocation.phone })
        await open(page, `${place}/contact`)
        await expect(locationContact.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue('location-contact@example.test')
        await saveDashboardFixesEvidence(page, testInfo, 'website-location-contact-375.png')

        const announcementPath = `/dashboard/${tenant.slug}/website/brand/announcement`
        const configured = await page.request.patch(`/api/dashboard/settings?org=${tenant.slug}`, { data: { announcement: { headline: 'Kitchen update', description: 'Dinner starts at six.', enabled: true } } })
        expect(configured.status(), await configured.text()).toBe(200)
        const publicAnnouncement = async () => {
          const response = await page.request.get(`${seededSiteURL('restaurant')}/api/public/config?locale=en`, { headers: seededSiteHeaders('restaurant') })
          expect(response.status(), await response.text()).toBe(200)
          return (await response.json() as { announcement: { headline: string } | null }).announcement
        }
        expect(await publicAnnouncement()).toMatchObject({ headline: 'Kitchen update' })
        await open(page, `${announcementPath}/headline`)
        const headline = page.locator('#dashboard-panel-organization-announcement-headline')
        await headline.getByRole('textbox', { name: 'Headline', exact: true }).fill('')
        await expect(headline.getByTestId('catalog-save')).toBeEnabled()
        await saveDashboardFixesEvidence(page, testInfo, 'website-announcement-clear-375.png')
        await headline.getByTestId('catalog-save').click()
        await expect(page).toHaveURL(announcementPath)
        expect((await read()).announcement).toMatchObject({ headline: '', description: 'Dinner starts at six.', enabled: true })
        expect(await publicAnnouncement()).toBeNull()

        await open(page, `/dashboard/${tenant.slug}/website/preferences/currency`)
        const currency = page.locator('#dashboard-panel-organization-currency')
        await expect(currency.getByRole('radio', { name: /USD – \$/ })).toBeVisible()
        await saveDashboardFixesEvidence(page, testInfo, 'website-currency-375.png')
        await currency.getByRole('radio', { name: /^Euro/ }).check()
        await currency.getByTestId('catalog-save').click()
        await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/preferences`)
        expect((await read()).default_currency).toBe('EUR')
      } finally {
        const restoredLocation = await page.request.patch(locationPath, { data: { email: savedLocation.email, phone: savedLocation.phone } })
        expect(restoredLocation.status(), await restoredLocation.text()).toBe(200)
        expect(await locationOverview()).toMatchObject({ email: savedLocation.email, phone: savedLocation.phone })
        const restored = await page.request.patch(`/api/dashboard/settings?org=${tenant.slug}`, { data: { contact_email: before.contact_email ?? '', default_currency: before.default_currency, announcement: before.announcement } })
        expect(restored.status(), await restored.text()).toBe(200)
        const after = await read()
        expect(after.contact_email ?? '').toBe(before.contact_email ?? '')
        expect(after.default_currency).toBe(before.default_currency)
      }
    } finally { await release() }
  })

  test('a draft website language can be deleted while a published language offers Hide', async ({ page, baseURL }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const localesPath = `/api/editor/organizations/${tenant.organizationId}/locales`
    const read = async () => {
      const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'list_organization_locales', args: { organization_id: tenant.organizationId } })
      expect(response.status(), await response.text()).toBe(200)
      return mcpData<{ locales: Array<{ locale: string; status: string }> }>(await response.json()).locales
    }
    try {
      const before = await read()
      const source = await page.request.delete(`${localesPath}/en`)
      expect(source.status(), await source.text()).toBe(422)
      const published = await page.request.delete(`${localesPath}/ja`)
      expect(published.status(), await published.text()).toBe(409)
      const draft = page.getByTestId('catalog-remove-de')
      await page.setViewportSize(EVIDENCE_PHONE)
      await open(page, `/dashboard/${tenant.slug}/website/preferences/localization`)
      await expect(page.getByTestId('catalog-language-ja')).toContainText('Hide')
      await expect(page.getByTestId('catalog-remove-ja')).toHaveCount(0)
      await page.getByTestId('catalog-add-de').click()
      await expect(page.getByTestId('catalog-language-de')).toContainText('Draft')
      await draft.click()
      const confirmation = page.getByRole('dialog', { name: 'Delete Deutsch', exact: true })
      await expect(confirmation).toBeVisible()
      await saveDashboardFixesEvidence(page, testInfo, 'website-language-remove-375.png')
      await confirmation.getByRole('button', { name: 'Delete permanently', exact: true }).click()
      await expect(page.getByTestId('catalog-language-de')).toHaveCount(0)
      expect(await read()).toEqual(before)
      await expect(page.getByTestId('catalog-add-de')).toBeVisible()
    } finally {
      try {
        const removed = await page.request.delete(`${localesPath}/de`)
        expect(removed.status(), await removed.text()).toBe(200)
        expect((await read()).some(language => language.locale === 'de')).toBe(false)
      } finally { await release() }
    }
  })

  test('the inquiry form adds a question from its screen and removes it from its own, read back through the settings', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const stored = async () => {
      const response = await page.request.get(`/api/dashboard/settings?org=${tenant.slug}`)
      expect(response.status(), await response.text()).toBe(200)
      return (await response.json() as { settings: { inquiry_questions: Array<{ label: string }> } }).settings.inquiry_questions.map(question => question.label)
    }
    try {
      const before = await stored()
      await open(page, `/dashboard/${tenant.slug}/website/inquiry-form/new`)
      const added = page.locator('#dashboard-panel-form-question-new')
      await added.getByRole('textbox', { name: 'Question', exact: true }).fill('E2E allergies?')
      await added.getByRole('button', { name: 'Add', exact: true }).click()
      await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/inquiry-form`)
      expect(await stored()).toEqual([...before, 'E2E allergies?'])
      await page.getByRole('link', { name: /^E2E allergies\?/ }).click()
      await page.locator('#dashboard-panel-form-question').getByRole('button', { name: 'Remove question', exact: true }).click()
      await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/inquiry-form`)
      expect(await stored()).toEqual(before)
    } finally { await release() }
  })

  test('a phone opens its sole location and moves between days across a month boundary', async ({ page }, testInfo) => {
    const tenant = seededTenant('legal')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/calendar/2026-11-30?view=month`)
    const day = page.locator('#dashboard-panel-calendar-day')
    await expect(day.getByText('Raleigh Office', { exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('location_id')).toBeNull()
    await expect(day.getByRole('button', { name: 'Block date', exact: true })).toBeVisible()
    const scope = new URL(page.url()).searchParams.get('location_id')
    // A day opens over its month and has no pager: the next day across the month boundary is opened from the next month's grid.
    const close = () => day.locator('[data-testid="dashboard-navbar-back"], [data-testid="dashboard-navbar-close"]').filter({ visible: true }).first().click()
    await close()
    await page.getByLabel('Next month', { exact: true }).first().click()
    await page.getByTestId('month-2026-12').getByTestId('day-2026-12-01').getByRole('link').first().click()
    await expect(day.getByRole('heading', { name: 'Tuesday, December 1', exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('location_id')).toBe(scope)
    await close()
    await page.getByLabel('Previous month', { exact: true }).first().click()
    await page.getByTestId('month-2026-11').getByTestId('day-2026-11-30').getByRole('link').first().click()
    await expect(day.getByRole('heading', { name: 'Monday, November 30', exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('location_id')).toBe(scope)
    await page.screenshot({ path: testInfo.outputPath('calendar-phone.png'), fullPage: true })
  })

  test('a location change removes the previous availability action while the new location loads', async ({ page }) => {
    const tenant = seededTenant('restaurant')
    const response = await page.request.get(`/api/dashboard/locations?org=${tenant.slug}&organization=true`)
    expect(response.status(), await response.text()).toBe(200)
    const { locations } = await response.json() as { locations: Array<{ id: string }> }
    const first = locations.find(location => location.id === tenant.locations.brooklyn!.id)
    const second = locations.find(location => location.id === tenant.locations['west-village']!.id)
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (!first || !second) throw new Error('The restaurant’s seeded locations were not returned')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/calendar/2026-11-25?location_id=${first.id}`)
    const day = page.locator('#dashboard-panel-calendar-day')
    await expect(day.getByRole('button', { name: 'Block date', exact: true })).toBeVisible()
    let release!: () => void, requested!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const pending = new Promise<void>(resolve => { requested = resolve })
    await page.route('**/api/dashboard/bookings/calendar?*', async route => {
      const query = new URL(route.request().url()).searchParams
      const path = query.get('path')
      if (query.get('view') === 'screen' && path && new URL(path, 'https://dashboard.local').searchParams.get('location_id') === second.id) {
        requested()
        await held
      }
      await route.continue()
    })
    try {
      await day.getByRole('combobox', { name: 'Location', exact: true }).click()
      await page.getByRole('option', { name: second.title, exact: true }).click()
      await pending
      await expect(day.getByRole('button', { name: 'Block date', exact: true })).toHaveCount(0)
      release()
      await expect(day.getByRole('button', { name: 'Block date', exact: true })).toBeVisible()
    } finally { release() }
  })

  test('an empty phone Posts screen offers existing social connections and a first post', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    await page.setViewportSize(EVIDENCE_PHONE)
    await open(page, `/dashboard/${tenant.slug}/website`)
    await page.getByTestId('catalog-website-posts-featured-card').click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/posts`)
    const posts = page.locator('#dashboard-panel-organization-posts')
    await expect(posts.getByRole('heading', { name: 'No posts yet', exact: true })).toBeVisible()
    await expect(posts.getByRole('link', { name: 'Connect Facebook', exact: true })).toBeVisible()
    await expect(posts.getByRole('link', { name: 'Connect Instagram', exact: true })).toBeVisible()
    await expect(posts.getByRole('link', { name: 'Write a post', exact: true })).toHaveAttribute('href', `/dashboard/${tenant.slug}/website/posts/new`)
    await page.screenshot({ path: testInfo.outputPath('posts-phone.png'), fullPage: true })
    await posts.getByRole('link', { name: 'Write a post', exact: true }).click()
    const editor = page.locator('#dashboard-panel-post-editor')
    await expect(editor.getByRole('checkbox', { name: 'Website', exact: true })).toBeChecked()
    await expect(editor.getByText('5000/5000', { exact: false })).toBeVisible()
    await expect(editor.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled()
    await expect(editor.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled()
    await editor.getByRole('textbox', { name: 'Caption' }).fill('A new post from the Website workspace.')
    const discord = editor.getByRole('link', { name: 'Connect Discord' })
    await expect(discord).toBeAttached()
    await discord.scrollIntoViewIfNeeded()
    await expect(editor.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled()
    await saveDashboardFixesEvidence(page, testInfo, 'website-new-social-post-375.png')
    const postsApi = `/api/editor/organizations/${tenant.organizationId}/posts`
    await page.route(url => url.pathname.startsWith(postsApi + '/') && url.pathname.endsWith('/publish'), async route => {
      const body = route.request().postDataJSON()
      expect(body.targets).toEqual([{ channel: 'organization' }])
      await route.continue({ postData: { ...body, targets: [...body.targets, { channel: 'instagram', target_id: 'disconnected-account', connection_revision: 'disconnected' }] } })
    })
    const publication = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/publish') && response.request().method() === 'POST')
    const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/editor/organizations/${tenant.organizationId}/posts`)
    await editor.getByRole('button', { name: 'Publish', exact: true }).click()
    const response = await created
    expect(response.status()).toBe(201)
    const { post: { id } } = await response.json()
    const resource = `/api/editor/organizations/${tenant.organizationId}/posts/${id}`
    try {
      const result = await (await publication).json()
      expect(result).toMatchObject({ ok: false, outcomes: [
        { channel: 'organization', status: 'published' },
        { channel: 'instagram', status: 'skipped', code: 'not_connected' },
      ] })
      await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/posts/${id}?publish_failure=instagram%3Anot_connected`)
      await expect(editor.getByText('Instagram · Not published. Connect Instagram, then publish.', { exact: false })).toBeVisible()
      await expect(editor.getByText('Published on Website', { exact: true })).toBeVisible()
      await expect(editor.getByRole('button', { name: 'Publish again', exact: true })).toHaveCount(0)
      await saveDashboardFixesEvidence(page, testInfo, 'website-post-partial-publish-375.png')
      // The post as its own screen reads it: published on the website, with the caption it was written with.
      const stored = await page.request.get(resolveDashboardRoute(`/dashboard/${tenant.slug}/website/posts/${id}`)!.documentPath)
      expect(stored.status(), await stored.text()).toBe(200)
      const document = catalogScreenDocumentSchema.parse(await stored.json())
      expect(document.fields.find(field => field.key === 'body')?.value).toBe('A new post from the Website workspace.')
      expect(document.rows.find(row => row.id === 'organization')).toMatchObject({ status: 'success' })
    } finally {
      expect((await page.request.delete(resource)).status()).toBe(200)
    }
  })

  test('Website create forms and shortcuts expose their actions on a phone', async ({ page }, testInfo) => {
    const tenant = seededTenant('lodging')
    const website = `/dashboard/${tenant.slug}/website`
    await page.setViewportSize(EVIDENCE_PHONE)

    const legal = seededTenant('legal')
    const articleList = `/dashboard/${legal.slug}/website/blog`
    await open(page, `${articleList}/new`)
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled()
    await expect(page.getByRole('textbox', { name: 'Post title', exact: true })).toHaveCSS('font-family', 'Poppins')
    await saveDashboardFixesEvidence(page, testInfo, 'website-new-article-375.png', true)
    await page.getByRole('textbox', { name: 'Post title', exact: true }).fill('Documents to bring to a consultation')
    const articleBody = page.getByRole('textbox', { name: 'Article body', exact: true })
    await articleBody.fill('Bring the letters and forms you have received about your case.')
    await expectDashboardFont(articleBody)
    const articleAPI = `/api/editor/organizations/${legal.organizationId}/blog`
    const articleCreated = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `${articleAPI}/posts`)
    // Publish keeps the writing as a draft, then asks for what it still needs.
    await page.getByTestId('catalog-publish').click()
    const response = await articleCreated
    expect(response.status()).toBe(200)
    const { id } = await response.json()
    try {
      const check = page.locator('#dashboard-panel-blog-article-publish')
      await expect(page).toHaveURL(`${articleList}/${id}/publish`)
      await check.getByTestId('catalog-setting-category').click()
      await page.getByRole('combobox', { name: 'Category', exact: true }).click()
      await page.getByRole('option', { name: 'Client guides', exact: true }).click()
      await page.locator('#dashboard-panel-blog-article-category').getByRole('button', { name: 'Save', exact: true }).click()
      await check.getByRole('button', { name: 'Publish', exact: true }).click()
      await expect(page).toHaveURL(`${articleList}/${id}`)
      // Its byline is one of its settings, and a new author is added where one is chosen.
      const authorName = `Editorial byline ${crypto.randomUUID()}`
      await page.getByTestId('editor-settings').click()
      await expect(page.getByTestId('catalog-status')).toContainText('Published')
      const visibility = await page.request.get(resolveDashboardRoute(`${articleList}/${id}/visibility`)!.documentPath)
      expect(visibility.status()).toBe(200)
      expect(catalogScreenDocumentSchema.parse(await visibility.json()).fields.map(field => field.value)).toEqual(['listed'])
      const stored = await mcpRequest(page.request, new URL(page.url()).origin, { method: 'tools/call', toolName: 'get_blog_post', args: { organization_id: legal.organizationId, post_id: id } })
      expect(stored.status()).toBe(200)
      expect(mcpData<{ post: unknown }>(await stored.json()).post).toMatchObject({ status: 'published', visibility: 'listed' })
      await page.getByTestId('catalog-setting-author').click()
      await page.getByRole('button', { name: 'Add author', exact: true }).click()
      await page.getByRole('textbox', { name: 'Author name', exact: true }).fill(authorName)
      await page.getByRole('button', { name: 'Add author', exact: true }).click()
      await expect(page.getByRole('combobox', { name: 'Author', exact: true })).toContainText(authorName)
      await page.locator('#dashboard-panel-blog-article-author').getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page).toHaveURL(`${articleList}/${id}/settings`)
      await open(page, `${articleList}/${id}/settings`)
      await expect(page.getByTestId('catalog-setting-author')).toContainText(authorName)
    } finally {
      expect((await page.request.delete(`${articleAPI}/${id}`)).status()).toBe(200)
    }

    await open(page, `${website}/blog/categories/new`)
    const create = page.getByRole('button', { name: 'Create', exact: true })
    await expect(create).toBeDisabled()
    await saveDashboardFixesEvidence(page, testInfo, 'website-new-category-375.png')
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Walks')
    await expect(create).toBeEnabled()

    await open(page, `${website}/careers/new`)
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled()
    await saveDashboardFixesEvidence(page, testInfo, 'website-new-job-375.png')

    await open(page, `${website}/booking`)
    const methods = page.getByTestId('catalog-home-booking-methods')
    await expect(methods).toHaveAttribute('href', `/dashboard/${tenant.slug}/products?kind=stay`)
    await saveDashboardFixesEvidence(page, testInfo, 'website-booking-methods-375.png')
    await methods.click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}/products?kind=stay`)

    await open(page, website)
    const reviews = page.getByRole('link', { name: 'View reviews', exact: true })
    await expect(reviews).toHaveAttribute('href', `${website}/reviews`)
    await reviews.scrollIntoViewIfNeeded()
    await saveDashboardFixesEvidence(page, testInfo, 'website-overview-reviews-375.png')
    await reviews.click()
    await expect(page).toHaveURL(`${website}/reviews`)
  })

  test('an unconnected business offers optional payment setup without an empty debt warning', async ({ page }, testInfo) => {
    const tenant = seededTenant('legal')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      const balances = await page.request.get(`/api/dashboard/payments/unpaid?org=${tenant.slug}`)
      expect(balances.status(), await balances.text()).toBe(200)
      expect(await balances.json()).toEqual({ bookings: [], note: null })
      await page.setViewportSize(PHONE)
      await open(page, `/dashboard/${tenant.slug}/payments`)
      const payments = page.locator('#dashboard-panel-organization-payments')
      await expect(payments.getByRole('link', { name: /Accept online payments/ })).toBeVisible()
      await expect(payments.getByText('Loading payments to collect…', { exact: true })).toHaveCount(0)
      await expect(payments.getByRole('link', { name: /Payments to collect|Unpaid/ })).toHaveCount(0)
      await expect(payments.getByText('Nobody owes you money', { exact: true })).toHaveCount(0)
    } finally { await release() }
  })

  test('calendar availability months save and reload without changing storage units', async ({ page }, testInfo) => {
    const tenant = seededTenant('lodging')
    const home = tenant.products['cabin-64']!
    const api = `/api/dashboard/stay-homes/${home.id}?org=${tenant.slug}`
    const path = `/dashboard/${tenant.slug}/calendar/settings/stay/availability-window?product_id=${home.id}&category=availability`
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const before = await page.request.get(api)
    expect(before.status()).toBe(200)
    const { home: original } = await before.json()
    try {
      await page.setViewportSize(EVIDENCE_PHONE)
      expect((await page.request.patch(api, { data: { calendar_rules: { ...original.calendar_rules, max_days_notice: 30 } } })).status()).toBe(200)
      await open(page, path)
      await expect(page.getByRole('radio', { name: '1 month in advance', exact: true })).toBeChecked()
      await page.getByRole('radio', { name: 'Dates unavailable by default', exact: true }).click()
      await page.getByTestId('catalog-save').click()
      await expect(page).not.toHaveURL(path)
      const closed = await page.request.get(api)
      expect(closed.status()).toBe(200)
      expect((await closed.json()).home.calendar_rules.max_days_notice).toBe(0)
      await open(page, path)
      await expect(page.getByRole('radio', { name: 'Dates unavailable by default', exact: true })).toBeChecked()
      for (const label of ['12 months in advance', '9 months in advance', '6 months in advance', '3 months in advance', 'All future dates']) {
        await expect(page.getByRole('radio', { name: label, exact: true })).toBeAttached()
      }
      await page.getByRole('radio', { name: '3 months in advance', exact: true }).click()
      await page.getByTestId('catalog-save').click()
      await expect(page).not.toHaveURL(path)
      const stored = await page.request.get(api)
      expect(stored.status()).toBe(200)
      expect((await stored.json()).home.calendar_rules.max_days_notice).toBe(90)
      await open(page, path)
      await expect(page.getByRole('radio', { name: '3 months in advance', exact: true })).toBeChecked()
      await captureWholePage(page, testInfo.outputPath('calendar-111-airbnb-availability-window-expanded-375.png'))
    } finally {
      expect((await page.request.patch(api, { data: { calendar_rules: original.calendar_rules } })).status()).toBe(200)
      await release()
    }
  })

  test('walk corrections show the host the selected month and bounded introduction', async ({ page }, testInfo) => {
    const tenant = seededTenant('lodging')
    await page.setViewportSize(EVIDENCE_PHONE)
    const root = `/dashboard/${tenant.slug}`
    await open(page, `${root}/earnings/performance`)
    await expect(page.getByRole('dialog', { name: 'Performance', exact: true }).getByRole('heading', { name: 'Performance', exact: true })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Performance', exact: true }).getByText('Summary', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Performance', exact: true }).getByRole('group', { name: 'Earnings by month', exact: true })).toBeVisible()
    await page.screenshot({ fullPage: true, path: testInfo.outputPath('calendar-walk40-performance-off-375.png') })
    await page.getByRole('switch', { name: 'Display future earnings', exact: true }).click()
    await expect(page.getByRole('switch', { name: 'Display future earnings', exact: true })).toBeChecked()
    await page.screenshot({ fullPage: true, path: testInfo.outputPath('calendar-walk40-performance-on-375.png') })
    await open(page, `${root}/earnings`)
    await expect(page.getByTestId('dashboard-menu-performance')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-earnings-375.png') })
    await open(page, `${root}/products/${tenant.products['cabin-64']!.id}`)
    await expect(page.getByTestId('catalog-custom-link')).toContainText('http')
    await page.getByTestId('catalog-custom-link').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-custom-link-375.png') })
    await open(page, accountAvailabilityPath(tenant.organizationId) + '/profile/bio')
    const bio = page.getByRole('textbox', { name: 'About you', exact: true })
    await expect(bio).toBeVisible()
    await expect(bio).toHaveCSS('border-top-width', '1px')
    await expect(page.getByText(/\d+ \/ 2000/)).toBeVisible()
    const original = await bio.inputValue()
    await bio.fill('a'.repeat(2001))
    await expect(page.getByRole('alert').filter({ hasText: 'This text is too long.' })).toBeVisible()
    await expect(page.getByTestId('catalog-save')).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-profile-validation-375.png') })
    await bio.fill(original)
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-profile-375.png') })
    await open(page, accountAvailabilityPath(tenant.organizationId) + '/profile/name')
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-profile-name-unchanged-375.png') })
    const restaurant = seededTenant('restaurant')
    await open(page, `/dashboard/${restaurant.slug}/products/first-menu`)
    await expect(page).toHaveURL(`/dashboard/${restaurant.slug}/products?kind=menu`)
    await expect(page.getByTestId(`selector-item-menu-${restaurant.locations['west-village']!.id}`)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-existing-menu-375.png') })
  })

  // A covered pane stays mounted under the one drawn over it, so each Back is the one of the pane in front.
  const paneBack = (page: Page, pane: string) => page.locator(`#dashboard-panel-${pane}`).getByTestId('dashboard-navbar-back')

  test('Messaging settings preserve the inbox filter, the open conversation and suggested replies', async ({ page }, testInfo) => {
    const messages = `/dashboard/${seededTenant('lodging').slug}/messages`
    const settings = `${messages}/settings`
    await page.setViewportSize(EVIDENCE_PHONE)
    // Past conversations is a page under Messages: its Back returns to the inbox.
    await open(page, messages)
    await expect(page.locator('[data-testid^="inbox-open:"]').first()).toBeVisible()
    // Messages opens on the business's guests.
    await expect(page.getByTestId('inbox-filter-guests')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByLabel('Messaging settings', { exact: true }).locator('svg')).toBeVisible()
    await expect.poll(() => page.locator('[data-testid^="inbox-avatar:"] img').evaluateAll(images => images.length > 0 && images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('messages-inbox-375.png') })
    await page.getByText('Past conversations', { exact: true }).click()
    await expect(page).toHaveURL(`${messages}/past`)
    await paneBack(page, 'messages-past').click()
    await expect(page).toHaveURL(messages)
    // Messaging settings is a panel over the inbox: its Close returns there.
    await page.getByLabel('Messaging settings', { exact: true }).click()
    await expect(page).toHaveURL(settings)
    const panel = page.getByRole('dialog', { name: 'Messaging settings', exact: true })
    await expect(panel.getByText('Blocked guests', { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(panel.getByText(/^(Manage quick replies|Suggested replies|Past conversations|Sent and upcoming|Blocked guests)$/)).toHaveText(['Manage quick replies', 'Suggested replies', 'Past conversations', 'Sent and upcoming', 'Blocked guests'])
    await page.screenshot({ path: testInfo.outputPath('messages-settings-375.png') })
    await panel.getByTestId('dashboard-navbar-close').click()
    await expect(page).toHaveURL(messages)
    // The settings keep the inbox's filter behind them and give it back.
    await open(page, `${messages}?unread=1`)
    await page.getByLabel('Messaging settings', { exact: true }).click()
    await expect(page).toHaveURL(`${settings}?unread=1`)
    await panel.getByTestId('dashboard-navbar-close').click()
    await expect(page).toHaveURL(`${messages}?unread=1`)
    // What they open goes back to them, still over the inbox as it was filtered.
    for (const [name, url, id] of [['Past conversations', 'past?from_settings=unread%3D1', 'messages-past'], ['Blocked guests', 'blocked?from_settings=unread%3D1', 'messages-blocked'],
      ['Sent and upcoming', 'scheduled?from_settings=unread%3D1', 'scheduled-guest-messages'],
      ['Manage quick replies', 'settings/quick-replies?unread=1', 'quick-replies']] as const) {
      await open(page, `${settings}?unread=1`)
      await panel.getByText(name, { exact: true }).click()
      await expect(page).toHaveURL(`${messages}/${url}`)
      await expect(paneBack(page, id)).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: testInfo.outputPath(`messages-from-settings-${id}-375.png`) })
      await paneBack(page, id).click()
      await expect(page).toHaveURL(`${settings}?unread=1`)
    }
    // Suggested replies is on or off in a sheet of its own, which says what the drafts use, and stays as it was left. Its Close returns to the inbox.
    await open(page, `${settings}?unread=1`)
    await panel.getByText('Suggested replies', { exact: true }).click()
    await expect(page).toHaveURL(`${settings}/suggested-replies?unread=1`)
    const suggestions = page.getByRole('dialog', { name: 'Suggested replies', exact: true })
    await expect(suggestions.getByTestId('dashboard-navbar-close')).toBeInViewport({ ratio: 1 })
    await expect(suggestions.getByTestId('dashboard-navbar-back')).toHaveCount(0)
    await suggestions.getByTestId('dashboard-navbar-close').click()
    await expect(page).toHaveURL(`${messages}?unread=1`)
    await open(page, `${settings}/suggested-replies`)
    await expect(suggestions.getByText("AI suggests replies using the conversation, the reservation and the information you've provided about the home.", { exact: true })).toBeInViewport({ ratio: 1 })
    const suggested = suggestions.getByRole('switch', { name: 'Suggested replies', exact: true })
    await expect(suggested).toBeChecked()
    await page.screenshot({ path: testInfo.outputPath('messages-suggested-replies-375.png') })
    await suggested.click()
    await open(page, `${settings}/suggested-replies`)
    await expect(suggested).not.toBeChecked()
    await suggested.click()
    await expect(suggested).toBeChecked()
    // On a wide screen the panel closes to the conversation that was open, not the list's first.
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, messages)
    await page.locator('[data-testid^="inbox-open:"]').nth(1).click()
    await expect(page.locator('#dashboard-panel-organization-messages-thread')).toBeVisible()
    const second = `${messages}/${(await page.locator('[data-testid^="inbox-open:"]').nth(1).getAttribute('data-testid'))!.replace('inbox-open:', '')}`
    await expect(page).toHaveURL(url => url.pathname.startsWith(second))
    await page.getByLabel('Messaging settings', { exact: true }).click()
    await expect(page).toHaveURL(settings)
    await expect(page.locator('#dashboard-panel-messaging-settings').getByText('Blocked guests', { exact: true })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('messages-settings-1440.png') })
    await page.locator('#dashboard-panel-messaging-settings').getByTestId('dashboard-navbar-close').click()
    await expect(page).toHaveURL(url => url.pathname.startsWith(second))
    await page.screenshot({ path: testInfo.outputPath('messages-settings-closed-1440.png') })
  })

  test('quick reply presets save and reload their canonical schedule', async ({ page }, testInfo) => {
    const tenant = seededTenant('lodging')
    const home = tenant.products['cabin-64']!
    const messages = `/dashboard/${tenant.slug}/messages`
    const settings = `${messages}/settings`
    const path = `${settings}/quick-replies`
    const api = `/api/dashboard/message-templates?org=${tenant.slug}&limit=100&offset=0`
    await page.setViewportSize(EVIDENCE_PHONE)
    // Manage quick replies, opened from Messaging settings on a phone, has a back arrow that returns to them.
    await open(page, settings)
    await page.getByText('Manage quick replies', { exact: true }).click()
    await expect(page).toHaveURL(path)
    await expect(paneBack(page, 'quick-replies')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-row-01-manage-quick-replies-back-375.png') })
    await paneBack(page, 'quick-replies').click()
    await expect(page).toHaveURL(settings)
    await expect(page.getByText('Messaging settings', { exact: true }).first()).toBeVisible()
    await open(page, path + '/new')
    // The details a message can carry, as Airbnb's dialog groups them.
    await page.getByRole('button', { name: 'Add details', exact: true }).click()
    const details = page.getByRole('dialog', { name: 'Add details', exact: true })
    await expect(details.getByText("Details are shortcuts that are personalized to your guest or home whenever they're used in a message.", { exact: true })).toBeInViewport({ ratio: 1 })
    // A home detail says how many homes have no value for it.
    await expect(details.getByRole('button', { name: /^House manual/ })).toHaveText(/^House manual · Not set for \d+ homes$/)
    expect((await details.getByRole('group').allTextContents()).map(text => text.replaceAll(/ · Not set for \d+ homes?/g, ''))).toEqual([
      'Most popularGuest first nameGuest last nameCheck-in dateCheck-in timeCheckout dateCheckout time',
      'Guest informationGuest first nameGuest last nameGuest full name',
      'Trip informationCheck-in dateCheck-in timeCheckout dateCheckout timeNumber of nightsNumber of guestsConfirmation code',
      'Home informationHome nameCityAddressWifi networkWifi passwordBedroomsBedsBathroomsHost first nameHost last nameHost phone numberDirectionsGetting aroundNeighborhood descriptionCheck-in methodCheckout instructionsHouse rulesHouse manualGuest accessInteraction with guests',
    ])
    await expect(details.getByRole('textbox')).toHaveCount(0)
    // The longest detail and its note stay inside the sheet.
    expect(await details.getByRole('group').getByRole('button').evaluateAll(buttons => Math.max(...buttons.map(button => button.getBoundingClientRect().right)))).toBeLessThanOrEqual(EVIDENCE_PHONE.width - 24)
    await captureWholePage(page, testInfo.outputPath('messages-add-details-375.png'))
    // Chosen details are put in the text on Done, in the order chosen; Cancel puts none.
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    const trip = details.getByRole('group', { name: 'Trip information', exact: true })
    await trip.getByRole('button', { name: 'Number of nights', exact: true }).click()
    await details.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(details).toHaveCount(0)
    await expect(message).toHaveText('')
    await page.getByRole('button', { name: 'Add details', exact: true }).click()
    await expect(trip.getByRole('button', { pressed: true })).toHaveCount(0)
    await trip.getByRole('button', { name: 'Check-in time', exact: true }).click()
    await expect(details.getByRole('button', { name: 'Check-in time', exact: true, pressed: true })).toHaveCount(2)
    await details.getByRole('button', { name: /^Wifi network/ }).click()
    await details.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(details).toHaveCount(0)
    await expect(message).toHaveText('Check-in time Wifi network')
    const title = 'Arrival timing'
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(title)
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Your {{nights}} nights arrival details are ready.')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    const review = (row: string) => page.getByTestId(`review-${row}`)
    const edit = (label: string) => page.getByRole('button', { name: `Edit, ${label}`, exact: true })
    // Without a schedule a reply is for every home and channel.
    await expect(review('template')).toContainText(title)
    await expect(review('channels')).toContainText('All channels')
    await expect(review('schedule')).toContainText('Not scheduled')
    await expect(edit('Choose homes')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('messages-review-unscheduled-375.png') })
    await edit('Scheduled for').click()
    await expect(page.getByRole('radio', { name: '5 minutes after a guest books', exact: true })).toBeInViewport()
    await expect(page.getByRole('radio', { name: 'Custom time', exact: true })).toBeInViewport()
    await expect(page.getByRole('dialog', { name: 'Schedule message', exact: true }).getByRole('button', { name: 'Apply', exact: true })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('calendar-126-airbnb-scheduled-message-entry-375.png') })
    await page.getByRole('radio', { name: 'Custom time', exact: true }).click()
    const custom = page.getByRole('dialog', { name: 'Schedule message', exact: true })
    await expect(custom.getByRole('combobox', { name: 'Event', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-row-03-schedule-sentence-375.png') })
    await expect(custom.getByRole('checkbox')).toHaveCount(0)
    await custom.getByRole('switch', { name: 'Send if booked late', exact: true }).click()
    await expect(custom.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('calendar-127-airbnb-schedule-custom-draft-375.png') })
    await custom.getByRole('button', { name: 'Apply', exact: true }).click()
    const formRead = await page.request.get(`/api/dashboard/message-templates/new?org=${tenant.slug}&view=form`)
    expect(formRead.status()).toBe(200)
    const offerings = (await formRead.json()).fields.find((field: { key: string }) => field.key === 'schedule.product_ids').choices
    const offering = offerings.find((choice: { value: string }) => choice.value === home.id)
    await expect(review('schedule').getByText('1 day before check-in at 10:00 AM', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-late-booking-375.png') })
    await edit('Choose homes').click()
    const homes = page.getByRole('dialog', { name: 'Choose homes', exact: true })
    await homes.getByRole('button', { name: 'Select none', exact: true }).click()
    await homes.getByRole('textbox', { name: 'Search homes', exact: true }).fill(offering.label)
    await homes.getByRole('checkbox', { name: offering.label, exact: true }).click()
    await page.screenshot({ path: testInfo.outputPath('messages-choose-homes-375.png') })
    await homes.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(homes).toBeHidden()
    await expect(review('offerings').getByText('1 selected', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('messages-review-375.png') })
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(path)
    const response = await page.request.get(api)
    expect(response.status()).toBe(200)
    const created = (await response.json()).templates.find((entry: { title: string }) => entry.title === title)
    await writeFile(testInfo.outputPath('calendar-saved-message-scheduled.json'), JSON.stringify(created))
    expect(created.schedule).toMatchObject({ trigger: 'check_in', offset_days: -1, local_time: '10:00', send_if_booked_late: true, product_ids: [home.id] })
    await open(page, path)
    await expect(page.getByText('Number of nights', { exact: true })).toBeVisible()
    await expect(page.getByText('Number of nights', { exact: true })).toHaveCSS('font-weight', '500')
    await page.screenshot({ path: testInfo.outputPath('calendar-walk40-quick-tokens-375.png') })
    const quickDocument = await page.request.get(`/api/dashboard/message-templates?path=${encodeURIComponent(path)}`)
    expect(quickDocument.status()).toBe(200)
    const quickList = await quickDocument.json()
    expect(JSON.stringify(quickList)).toContain(title)
    await expect(page.getByTestId(`quick-reply-schedule:${created.id}`)).toHaveText('1 home · Scheduled · 1 day before check-in at 10:00 AM')
    const createReply = page.getByTestId('quick-reply-new')
    await expect(createReply).toBeInViewport({ ratio: 1 })
    await expect(createReply).toHaveAccessibleName('Create')
    await expect(page.getByText('Your quick replies', { exact: true })).toHaveCount(0)
    await captureWholePage(page, testInfo.outputPath('messages-quick-replies-list-375.png'))
    // The list sits beside an empty editor until a reply opens with its review.
    await page.setViewportSize({ width: 1280, height: 900 })
    // Create floats over the middle of the list's column, inside the window.
    await expect(createReply).toBeInViewport({ ratio: 1 })
    const createButton = (await createReply.boundingBox())!
    expect(Math.abs(createButton.x + createButton.width / 2 - 240)).toBeLessThanOrEqual(1)
    await expect(page.getByTestId(`quick-reply-name:${created.id}`)).toHaveCSS('font-size', '17px')
    await expect(page.getByTestId(`quick-reply-body:${created.id}`)).toHaveCSS('font-size', '16px')
    const emptyEditor = page.getByTestId('quick-replies-beside')
    await expect(emptyEditor.getByText('Your quick replies', { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(emptyEditor.getByTestId('quick-replies-beside-image')).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('step-edit')).toBeHidden()
    const listed = (await page.getByTestId(`quick-reply:${created.id}`).boundingBox())!
    expect(listed.x + listed.width).toBeLessThanOrEqual(480)
    await captureWholePage(page, testInfo.outputPath('messages-quick-replies-list-1280.png'))
    await page.getByTestId(`quick-reply:${created.id}`).click()
    await expect(page).toHaveURL(`${path}/${created.id}`)
    await expectPanes(page, ['quick-reply'])
    await expect(page.getByTestId('step-edit').getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(title)
    await expect(page.getByTestId('step-edit').getByRole('button', { name: 'Add details', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('step-review').getByText('1 day before check-in at 10:00 AM', { exact: true })).toBeVisible()
    await expect(page.getByTestId('step-review').getByTestId('catalog-delete')).toHaveText('Delete template')
    await expect(page.getByTestId('step-review').getByTestId('catalog-save')).toHaveText('Save')
    await page.getByTestId('step-edit').getByRole('button', { name: 'Add details', exact: true }).click()
    await expect(details.getByRole('group', { name: 'Most popular', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(details.getByRole('button', { name: 'Done', exact: true })).toBeInViewport({ ratio: 1 })
    await captureWholePage(page, testInfo.outputPath('messages-add-details-1280.png'))
    await details.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(details).toHaveCount(0)
    // Both steps are on screen, so the only way on is Save, filled once there is a change to save.
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0)
    const save = page.getByTestId('step-review').getByTestId('catalog-save')
    await expect(save).toBeDisabled()
    await page.getByTestId('step-edit').getByRole('textbox', { name: 'Name', exact: true }).fill('Arrival times')
    await expect(save).toBeEnabled()
    await expect(save).toHaveCSS('background-color', 'rgb(31, 37, 71)')
    await captureWholePage(page, testInfo.outputPath('messages-quick-reply-editor-review-1280.png'))
    await page.getByTestId('step-edit').getByRole('textbox', { name: 'Name', exact: true }).fill(title)
    await expect(save).toBeDisabled()
    // A detail its home has no value for is refused at Save, with the way to the home's own field, and nothing is saved.
    const text = page.getByTestId('step-edit').getByRole('textbox', { name: 'Message', exact: true })
    await text.fill('Read this first: {{house_manual}}')
    await save.click()
    await expect(page.getByText(`Add “House manual” for ${offering.label}, or take it out of the message.`, { exact: true })).toBeVisible()
    await expect(page.getByTestId('catalog-remedies').getByText(`House manual · ${offering.label}`, { exact: true })).toBeVisible()
    await captureWholePage(page, testInfo.outputPath('messages-detail-unset-1280.png'))
    expect((await (await page.request.get(api)).json()).templates.find((entry: { id: string }) => entry.id === created.id).body).toBe(created.body)
    // Changing the message takes the refusal away; the same message is refused again.
    await text.fill('Read this first.')
    await expect(page.getByTestId('catalog-remedies')).toHaveCount(0)
    await text.fill('Read this first: {{house_manual}}')
    await save.click()
    await page.getByTestId('catalog-remedies').getByText(`House manual · ${offering.label}`, { exact: true }).click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}/products/${home.id}/house-manual`)
    await open(page, `${path}/${created.id}`)
    await edit('Scheduled for').click()
    await expect(page.getByRole('dialog', { name: 'Schedule message', exact: true }).getByRole('radio', { name: "Don't schedule", exact: true })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('dialog', { name: 'Schedule message', exact: true }).getByTestId('dashboard-sheet-close')).toBeFocused()
    await captureWholePage(page, testInfo.outputPath('messages-quick-reply-schedule-1280.png'))
    await page.getByRole('dialog', { name: 'Schedule message', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click()
    await paneBack(page, 'quick-reply').click()
    await expect(page).toHaveURL(path)
    await page.setViewportSize(EVIDENCE_PHONE)
    await writeFile(testInfo.outputPath('calendar-saved-message-quick-document.json'), JSON.stringify(quickList))
    const nativePage = await page.request.get(api)
    expect(nativePage.status()).toBe(200)
    const nativeList = await nativePage.json()
    expect(nativeList.templates.every((entry: { schedule: unknown }) => entry.schedule !== null)).toBe(true)
    await writeFile(testInfo.outputPath('calendar-saved-message-ios-list.json'), JSON.stringify(nativeList))
    // Exact MessageTemplateWrite keys emitted by contract/1.9.6-74, with stayQuery's org only.
    const nativeBody = { title: created.title, body: created.body, version: created.version,
      schedule: { trigger: 'check_in', offset_days: -1, local_time: '10:00', product_ids: [home.id] } }
    const nativeEdit = await page.request.put(`/api/dashboard/message-templates/${created.id}?org=${tenant.slug}`, { data: nativeBody })
    expect(nativeEdit.status()).toBe(200)
    await writeFile(testInfo.outputPath('calendar-saved-message-ios-write.json'), JSON.stringify(nativeBody))
    await writeFile(testInfo.outputPath('calendar-saved-message-ios-response.json'), JSON.stringify(await nativeEdit.json()))
    const readEdited = await page.request.get(api)
    expect(readEdited.status()).toBe(200)
    const held = (await readEdited.json()).templates.find((entry: { id: string }) => entry.id === created.id)
    expect(held).toMatchObject({ title: created.title, body: created.body, schedule: created.schedule, version: created.version + 1 })
    created.version = held.version
    try {
      await open(page, path + '/' + created.id)
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveText('Your Number of nights nights arrival details are ready.')
      await captureWholePage(page, testInfo.outputPath('messages-quick-reply-editor-375.png'))
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await expect(review('schedule')).toBeVisible()
      await captureWholePage(page, testInfo.outputPath('messages-quick-reply-review-375.png'))
      await edit('Scheduled for').click()
      await expect(page.getByRole('dialog', { name: 'Schedule message', exact: true }).getByRole('radio', { name: "Don't schedule", exact: true })).toBeVisible()
      await expect(page.getByRole('dialog', { name: 'Schedule message', exact: true }).getByTestId('dashboard-sheet-close')).toBeFocused()
      await captureWholePage(page, testInfo.outputPath('messages-quick-reply-schedule-375.png'))
      await expect(page.getByRole('radio', { name: '1 day before check-in at 10:00 AM', exact: true })).toBeChecked()
      await page.getByRole('radio', { name: '1 day before checkout at 6:00 PM', exact: true }).click()
      await expect(page.getByRole('switch', { name: 'Send if booked late', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await edit('Scheduled for').click()
      await page.getByRole('radio', { name: 'Custom time', exact: true }).click()
      const checkout = page.getByRole('dialog', { name: 'Schedule message', exact: true })
      await expect(checkout.getByRole('combobox', { name: 'Event', exact: true })).toHaveText('Checkout')
      await expect(checkout.getByRole('combobox', { name: 'When to send', exact: true })).toHaveText('1 day before')
      await page.screenshot({ path: testInfo.outputPath('calendar-checkout-preset-375.png') })
      await checkout.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(review('schedule').getByText('1 day before checkout at 6:00 PM', { exact: true })).toBeVisible()
      await edit('Scheduled for').click()
      await page.getByRole('radio', { name: "Don't schedule", exact: true }).click()
      await expect(page.getByText(/\d+ scheduled sends? will be cancelled/)).toBeVisible()
      await page.getByText(/\d+ scheduled sends? will be cancelled/).scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('calendar-cancel-scheduled-sends-375.png') })
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await page.getByTestId('catalog-save').click()
      // Saved from Messaging settings' list, the editor returns to that list, whose Back is Messaging settings.
      await expect(page).toHaveURL(path)
      await expect(page.getByTestId(`quick-reply-schedule:${created.id}`)).toHaveText(`${offerings.length} homes · Not scheduled`)
      await page.screenshot({ path: testInfo.outputPath('messages-quick-replies-unscheduled-375.png') })
      await paneBack(page, 'quick-replies').click()
      await expect(page).toHaveURL(settings)
      const unscheduled = await page.request.get(api + '&kind=quick_reply')
      expect(unscheduled.status()).toBe(200)
      const stored = (await unscheduled.json()).templates.find((entry: { id: string }) => entry.id === created.id)
      expect(stored).toMatchObject({ kind: 'quick_reply', schedule: null, version: created.version + 1 })
      await writeFile(testInfo.outputPath('calendar-saved-message-unscheduled.json'), JSON.stringify(stored))
      created.version = stored.version
      // From a conversation: its quick replies, Manage, an edit and Save return to that conversation's Manage list; Back steps to the quick replies,
      // then to the conversation.
      const today = tenant.seedDay
      const inventory = await page.request.get('/api/dashboard/bookings/calendar', { params: {
        org: tenant.slug, view: 'all_homes', unit: 'nights', product_ids: JSON.stringify([tenant.products['cabin-01']!.id]), from: today, to: addLocalDays(today, 30),
      } })
      expect(inventory.status()).toBe(200)
      const stay = homeCalendarWindowSchema.parse(await inventory.json()).bookings.find(booking => booking.conversation_id)
      if (!stay?.conversation_id || !stay.guest_name) throw new Error('The lodging fixture requires a booked conversation with a named guest')
      const conversation = `${messages}/${stay.conversation_id}`
      await open(page, conversation)
      await expect(page.getByRole('button', { name: 'Attach', exact: true })).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: testInfo.outputPath('messages-conversation-375.png') })
      // Everyone in it is listed with what they are here, the guest too.
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const people = page.getByTestId('conversation-details')
      await expect(people.getByText('Host', { exact: true })).toBeVisible()
      await expect(people.getByText('Booker', { exact: true })).toBeVisible()
      await people.getByText('Mute this conversation', { exact: true }).click({ trial: true })
      await captureWholePage(page, testInfo.outputPath('messages-in-this-conversation-375.png'))
      await page.getByTestId('conversation-sheet').getByRole('button', { name: 'Close', exact: true }).click()
      await page.getByRole('button', { name: 'Attach', exact: true }).click()
      await page.getByRole('button', { name: 'Quick replies', exact: true }).click()
      await expect(page).toHaveURL(`${conversation}/quick-replies`)
      await page.getByText('Manage quick replies', { exact: true }).click()
      await expect(page).toHaveURL(`${conversation}/quick-replies/manage`)
      await page.getByText(title, { exact: true }).click()
      await expect(page).toHaveURL(`${conversation}/quick-replies/manage/${created.id}`)
      for (const viewport of [{ ...WIDE, width: 1280 }, EVIDENCE_PHONE]) {
        await page.setViewportSize(viewport)
        await expect(page.locator('#dashboard-panel-conversation-quick-reply').getByRole('textbox', { name: 'Message', exact: true })).toContainText('Your')
        await page.screenshot({ path: testInfo.outputPath(`quick-reply-message-${viewport.width}.png`) })
      }
      const renamed = `${title} at the door`
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill(renamed)
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await page.getByTestId('catalog-save').click()
      await expect(page).toHaveURL(`${conversation}/quick-replies/manage`)
      await expect(page.getByText(renamed, { exact: true })).toBeVisible()
      created.version += 1
      await paneBack(page, 'conversation-quick-replies-manage').click()
      await expect(page).toHaveURL(`${conversation}/quick-replies`)
      // On a phone the quick replies are a sheet over the conversation: its Close is the step back.
      await page.locator('#dashboard-panel-conversation-quick-replies').getByTestId('dashboard-navbar-close').click()
      await expect(page).toHaveURL(conversation)
      // Opened from Past, the conversation keeps the Past list beside it and opens its reservation under it; Blocked is a list of its own.
      const lock = await acquireTenantMutationLock(testInfo, tenant.organizationId)
      // Archiving is a same-origin browser action, so the request carries the page's origin as the dashboard's own does.
      const archive = (archived: boolean) => page.request.post(`/api/messages/${encodeURIComponent(stay.conversation_id)}/archive`, { data: { archived }, headers: { origin: new URL(page.url()).origin } })
      try {
        expect((await archive(true)).status()).toBe(200)
        await page.setViewportSize(WIDE)
        const bareThread = `${messages}/past/${stay.conversation_id}`
        const reservation = `${bareThread}/reservation/${stay.booking_id}`
        await open(page, bareThread)
        await expect(page).toHaveURL(reservation)
        await expectPanes(page, ['messages-past', 'organization-messages-thread', 'booking-details'])
        const record = page.locator('#dashboard-panel-booking-details')
        await expect(record.getByRole('heading', { name: 'Reservation', exact: true })).toBeVisible()

        // A tablet can send a mobile hint and still have room to show the reservation beside its conversation.
        await page.route(url => url.pathname === bareThread, route => route.continue({
          headers: { ...route.request().headers(), 'sec-ch-ua-mobile': '?1' },
        }), { times: 1 })
        await open(page, bareThread)
        await expect(page).toHaveURL(reservation)
        await expectPanes(page, ['messages-past', 'organization-messages-thread', 'booking-details'])

        await open(page, reservation)
        await expect(page).toHaveURL(reservation)
        await expectPanes(page, ['messages-past', 'organization-messages-thread', 'booking-details'])
        const stayDates = formatCalendarRange(stay.check_in_date, stay.check_out_date, 'en')
        await expect(record.getByTestId('catalog-stay-home').getByText(stayDates)).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('messages-past-thread-reservation-1440.png') })

        const pastFilters = new URLSearchParams({ q: stay.guest_name, search: '1' })
        const past = `${messages}/past?${new URLSearchParams([['kind', 'guests'], ...pastFilters])}`
        // The reservation link omits the workspace manager's default Guests filter.
        const addressed = `${reservation}?${new URLSearchParams([...pastFilters, ['pane', 'beside']])}`
        for (const [width, panes] of [
          [375, ['organization-messages-thread']],
          [1100, ['organization-messages-thread', 'booking-details']],
          [1440, ['messages-past', 'organization-messages-thread', 'booking-details']],
        ] as const) {
          await page.setViewportSize({ width, height: 900 })
          await open(page, past)
          const row = page.getByTestId(`inbox-open:${stay.conversation_id}`)
          await expect(row).toHaveAttribute('href', addressed)
          await row.click()
          await expect(page).toHaveURL(addressed)
          await expectPanes(page, [...panes])
          await page.goBack()
          await expect(page).toHaveURL(past)
        }
        await open(page, `${messages}/blocked`)
        await expect(page.locator('#dashboard-panel-messages-blocked')).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('messages-blocked-1440.png') })
      } finally {
        const restored = await archive(false).finally(lock)
        await page.setViewportSize(EVIDENCE_PHONE)
        expect(restored.status()).toBe(200)
      }
    } finally {
      expect((await page.request.delete(`/api/dashboard/message-templates/${created.id}?org=${tenant.slug}&kind=quick_reply`, { data: { version: created.version } })).status()).toBe(200)
    }
  })

  test('a scheduled quick reply is created, edited and deleted through its form in the vertical’s words', async ({ page }, testInfo) => {
    const restaurant = seededTenant('restaurant')
    const table = Object.values(restaurant.products).find(product => product.kind === 'table')
    if (!table) throw new Error('No restaurant table in the fixture')
    const title = 'Table reminder ' + testInfo.retry
    const list = async () => {
      const read = await page.request.get('/api/dashboard/message-templates', { params: { org: restaurant.slug, limit: '100', offset: '0' } })
      expect(read.status()).toBe(200)
      return (await read.json() as { templates: Array<{ id: string; title: string; body: string; version: number; schedule: Record<string, unknown> }> }).templates
    }
    await page.setViewportSize(PHONE)
    const replies = `/dashboard/${restaurant.slug}/messages/settings/quick-replies`
    await open(page, replies)
    await page.getByRole('link', { name: 'Create', exact: true }).click()
    const form = quickReply(page, 'New quick reply')
    const editing = quickReply(page, 'Edit template')
    const reviewing = quickReply(page, 'Review template')
    const edit = (label: string) => reviewing.getByRole('button', { name: `Edit, ${label}`, exact: true })
    // The shown choice is the one whose stored value the form document holds, read through the document's own endpoint.
    const formDocument = await page.request.get('/api/dashboard/message-templates/new', { params: { org: restaurant.slug, view: 'form' } })
    expect(formDocument.status()).toBe(200)
    const fields = (await formDocument.json() as { fields: Array<{ key: string; value: string; choices?: Array<{ value: string; label: string }> }> }).fields
    const choiceLabel = (key: string, value: string) => fields.find(field => field.key === key)!.choices!.find(choice => choice.value === value)!.label
    expect(fields.find(field => field.key === 'trigger')!.value).toBe('check_in')
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill(title)
    await form.getByRole('textbox', { name: 'Message', exact: true }).fill('We look forward to seating you.')
    await form.getByRole('button', { name: 'Next', exact: true }).click()
    await edit('Scheduled for').click()
    await page.getByRole('radio', { name: 'Custom time', exact: true }).click()
    const custom = page.getByRole('dialog', { name: 'Schedule message', exact: true })
    await expect(custom.getByRole('combobox', { name: 'Event', exact: true })).toHaveText(choiceLabel('trigger', 'check_in'))
    await custom.getByRole('combobox', { name: 'When to send', exact: true }).click()
    await page.getByRole('option', { name: '1 hour before', exact: true }).click()
    await expect(custom.getByRole('combobox', { name: 'When to send', exact: true })).toHaveText(choiceLabel('timing', 'h:-1'))
    await expect(custom.getByRole('button', { name: 'Time', exact: true })).toHaveCount(0)
    await custom.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(reviewing.getByTestId('review-schedule').getByText('1 hour before reservation start', { exact: true })).toBeVisible()
    await edit('Choose tables and experiences').click()
    const tables = page.getByRole('dialog', { name: 'Choose tables and experiences', exact: true })
    await tables.getByRole('button', { name: 'Select none', exact: true }).click()
    await tables.getByRole('checkbox', { name: table.name, exact: true }).click()
    await tables.getByRole('button', { name: 'Apply', exact: true }).click()
    await reviewing.getByTestId('catalog-save').click()
    await expect(reviewing).toBeHidden()
    const created = (await list()).find(template => template.title === title)
    expect(created).toMatchObject({ body: 'We look forward to seating you.', version: 1,
      schedule: { trigger: 'check_in', offset_hours: -1, product_ids: [table.id] } })

    await open(page, `${replies}/${created!.id}`)
    await editing.getByRole('textbox', { name: 'Message', exact: true }).fill('Your table is ready when you are.')
    await editing.getByRole('button', { name: 'Next', exact: true }).click()
    await edit('Scheduled for').click()
    // A custom time opens beneath the other choices, so it can still be changed for one of them or taken off.
    await expect(custom.getByRole('radio', { name: 'Custom time', exact: true })).toBeChecked()
    await expect(custom.getByRole('radio', { name: "Don't schedule", exact: true })).toBeVisible()
    await custom.getByRole('combobox', { name: 'Event', exact: true }).click()
    await page.getByRole('option', { name: 'Reservation end', exact: true }).click()
    await custom.getByRole('combobox', { name: 'When to send', exact: true }).click()
    await page.getByRole('option', { name: 'On the day', exact: true }).click()
    await custom.getByRole('button', { name: 'Time', exact: true }).click()
    await page.getByTestId('time-09:30').click()
    await custom.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(reviewing.getByTestId('review-schedule').getByText('Day of reservation end at 9:30 AM', { exact: true })).toBeVisible()
    await reviewing.getByTestId('catalog-save').click()
    await expect(reviewing).toBeHidden()
    expect((await list()).find(template => template.id === created!.id)).toMatchObject({
      body: 'Your table is ready when you are.', version: 2,
      schedule: { trigger: 'check_out', offset_days: 0, local_time: '09:30', product_ids: [table.id] } })

    await open(page, `${replies}/${created!.id}`)
    await editing.getByRole('button', { name: 'Next', exact: true }).click()
    // A confirmation that is cancelled returns focus to the control that opened it.
    await reviewing.getByTestId('catalog-delete').click()
    await page.getByRole('dialog', { name: 'Delete template', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Delete template', exact: true })).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => { const at = document.activeElement; const opener = document.querySelector('[data-testid="catalog-delete"]'); return at === opener ? 'catalog-delete' : `${at?.getAttribute('role')}|tabindex ${at?.getAttribute('tabindex')}|${at?.textContent?.slice(0, 40)}|opener disabled ${opener?.getAttribute('aria-disabled')}` })).toBe('catalog-delete')
    await reviewing.getByTestId('catalog-delete').click()
    await page.getByRole('dialog', { name: 'Delete template', exact: true }).getByTestId('catalog-confirm').click()
    await expect(reviewing).toBeHidden()
    expect((await list()).some(template => template.id === created!.id)).toBe(false)
  })

  test('a host schedules a personalized direct-booking message and edits a home fee', async ({ page, baseURL }, testInfo) => {
    test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Writes only to the isolated E2E fixture')
    const tenant = seededTenant('lodging')
    const home = tenant.products['cabin-02']
    if (!home) throw new Error('The lodging fixture is missing a home with an upcoming reservation')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const templates = '/api/dashboard/message-templates'
    const homeApi = `/api/dashboard/stay-homes/${home.id}?org=${tenant.slug}`
    const title = 'Stay reminder'
    let created: { id: string; version: number } | undefined
    let restoreFees: { calendar_rules: unknown } | undefined
    try {
      await page.setViewportSize(PHONE)
      const replies = `/dashboard/${tenant.slug}/messages/settings/quick-replies`
      await open(page, `${replies}/new`)
      const form = quickReply(page, 'New quick reply')
      const reviewing = quickReply(page, 'Review template')
      const edit = (label: string) => reviewing.getByRole('button', { name: `Edit, ${label}`, exact: true })
      await form.getByRole('textbox', { name: 'Name', exact: true }).fill(title)
      await form.getByRole('textbox', { name: 'Message', exact: true }).fill('Hey ')
      await form.getByRole('button', { name: 'Add details', exact: true }).click()
      const details = page.getByRole('dialog', { name: 'Add details', exact: true })
      await details.getByRole('group', { name: 'Most popular', exact: true }).getByRole('button', { name: 'Guest first name', exact: true }).click()
      await details.getByRole('button', { name: 'Done', exact: true }).click()
      await expect(form.getByRole('textbox', { name: 'Message', exact: true })).toHaveText('Hey Guest first name')
      await expect(page.getByRole('dialog', { name: 'Add details', exact: true })).toHaveCount(0)
      await form.getByRole('button', { name: 'Next', exact: true }).click({ trial: true })
      await page.screenshot({ path: testInfo.outputPath('messages-edit-template-390.png') })
      await form.getByRole('button', { name: 'Next', exact: true }).click()
      await edit('Scheduled for').click()
      await page.getByRole('radio', { name: 'Custom time', exact: true }).click()
      const custom = page.getByRole('dialog', { name: 'Schedule message', exact: true })
      await custom.getByRole('combobox', { name: 'When to send', exact: true }).click()
      await page.getByRole('option', { name: '10 days after', exact: true }).click()
      await custom.getByRole('button', { name: 'Apply', exact: true }).click()
      // A home is listed by the name its hosts gave it, which the form document holds.
      const formDocument = await page.request.get(`${templates}/new`, { params: { org: tenant.slug, view: 'form' } })
      expect(formDocument.status()).toBe(200)
      const offered = (await formDocument.json() as { fields: Array<{ key: string; choices?: Array<{ value: string; label: string }> }> }).fields
        .find(field => field.key === 'schedule.product_ids')!.choices!.find(choice => choice.value === home.id)!.label
      await edit('Choose homes').click()
      const homes = page.getByRole('dialog', { name: 'Choose homes', exact: true })
      await homes.getByRole('button', { name: 'Select none', exact: true }).click()
      await homes.getByRole('textbox', { name: 'Search homes', exact: true }).fill(offered)
      await homes.getByRole('checkbox', { name: offered, exact: true }).click()
      await homes.getByRole('button', { name: 'Apply', exact: true }).click()
      await edit('Booking channels').click()
      const channels = page.getByRole('dialog', { name: 'Booking channels', exact: true })
      await channels.getByRole('checkbox', { name: 'Direct', exact: true }).click()
      await page.screenshot({ path: testInfo.outputPath('messages-booking-channels-390.png') })
      await channels.getByRole('button', { name: 'Apply', exact: true }).click()
      await expect(reviewing.getByTestId('review-channels').getByText('Direct', { exact: true })).toBeVisible()
      await reviewing.getByTestId('catalog-save').click()
      await expect(reviewing).toBeHidden()
      await page.setViewportSize(EVIDENCE_PHONE)
      const token = page.locator('[data-testid^="quick-reply:"]').filter({ hasText: title }).getByText('Guest first name', { exact: true })
      await expect(token).toBeVisible()
      await expect(token).toHaveCSS('font-weight', '500')
      await page.screenshot({ path: testInfo.outputPath('quick-reply-tokens-375.png') })
      const list = await page.request.get(templates, { params: { org: tenant.slug, limit: '100', offset: '0' } })
      expect(list.status()).toBe(200)
      const { templates: entries } = await list.json() as { templates: Array<{ id: string; version: number; title: string; body: string; schedule: unknown }> }
      created = entries.find(entry => entry.title === title)
      expect(created).toMatchObject({ body: 'Hey {{guest_first_name}}', schedule: { product_ids: [home.id], channels: ['direct'], offset_days: 10 } })

      // A home's fees are kept where Airbnb keeps them: the calendar's pricing settings.
      const fees = `/dashboard/${tenant.slug}/calendar/settings/stay/fees?product_id=${encodeURIComponent(home.id)}`
      const readHome = async () => {
        const response = await page.request.get(homeApi)
        expect(response.status()).toBe(200)
        return (await response.json() as { home: { calendar_rules: unknown } }).home
      }
      await page.setViewportSize({ width: WIDE.width, height: 1050 })
      await open(page, fees)
      await expect(page.getByRole('heading', { name: 'Fees', exact: true })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Additional fees', exact: true })).toBeVisible()
      const feeCard = page.getByTestId('catalog-cleaning')
      await feeCard.click()
      const cleaning = page.getByRole('spinbutton', { name: 'Cleaning fee (THB)', exact: true })
      await cleaning.fill('25')
      restoreFees = { calendar_rules: (await readHome()).calendar_rules }
      const saving = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === new URL(homeApi, baseURL).pathname)
      await page.getByTestId('catalog-save').click()
      const saved = await saving
      expect(saved.status(), await saved.text()).toBe(200)
      expect(await readHome()).toMatchObject({ calendar_rules: { standard_fees: { PASS_THROUGH_CLEANING_FEE: 25 } } })
      await expect(feeCard).toContainText('฿25')
      await feeCard.click()
      await expect(cleaning).toHaveValue('25')
      await expect(cleaning).toHaveAttribute('aria-valuetext', '฿25')
      await page.screenshot({ path: testInfo.outputPath('home-fees.png') })
      // Like Airbnb, a fee is never blank: clearing it is $0, which is saved and stays.
      await cleaning.fill('0')
      await expect(page.getByRole('button', { name: 'Cleaning fee (THB) −', exact: true })).toBeDisabled()
      const clearing = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === new URL(homeApi, baseURL).pathname)
      await page.getByTestId('catalog-save').click()
      const cleared = await clearing
      expect(cleared.status(), await cleared.text()).toBe(200)
      expect(await readHome()).toMatchObject({ calendar_rules: { standard_fees: { PASS_THROUGH_CLEANING_FEE: 0 } } })
      await expect(feeCard).toContainText('฿0')

      // Amenities, as Airbnb's: Edit and + in its own header. On a phone each opens a sheet over it that steps back to it;
      // on a desktop each opens beside it, where Amenities and its buttons stay.
      const amenities = `/dashboard/${tenant.slug}/products/${home.id}/amenities?kind=stay`
      const pane = (name: string) => page.locator('[id^="dashboard-panel-"]').filter({ has: page.getByRole('heading', { name, exact: true }) }).last()
      const actions = [['add', 'Add amenity', 'Add amenities'], ['edit', 'Edit', 'Edit amenities']] as const
      await page.setViewportSize(PHONE)
      await open(page, amenities)
      for (const [action, label, opened] of actions) {
        const button = pane('Amenities').getByTestId(`dashboard-action-${action}`)
        await expect(button).toBeVisible()
        await expect(button).toHaveAccessibleName(label)
        await button.click()
        await expect(page.getByRole('heading', { name: opened, exact: true })).toBeVisible()
        await pane(opened).locator('[data-testid="dashboard-navbar-back"], [data-testid="dashboard-navbar-close"]').filter({ visible: true }).first().click()
        await expect(page.getByRole('heading', { name: opened, exact: true })).toBeHidden()
        await expect(pane('Amenities').getByTestId(`dashboard-action-${action}`)).toBeVisible()
      }
      await page.screenshot({ path: testInfo.outputPath('home-amenities-phone.png') })
      await page.setViewportSize(WIDE)
      await open(page, amenities)
      for (const [action, label, opened] of actions) {
        const button = pane('Amenities').getByTestId(`dashboard-action-${action}`)
        await expect(button).toBeVisible()
        await expect(button).toHaveAccessibleName(label)
        await button.click()
        await expect(pane(opened)).toBeVisible()
        await expect(pane('Amenities')).toBeVisible()
      }
      await expect(page.getByRole('heading', { name: 'Add amenities', exact: true })).toBeHidden()
      await page.screenshot({ path: testInfo.outputPath('home-amenities-wide.png') })
    } finally {
      try {
        if (created) expect((await page.request.delete(`${templates}/${created.id}`, { params: { org: tenant.slug }, data: { version: created.version } })).status()).toBe(200)
        if (restoreFees) expect((await page.request.patch(homeApi, { data: restoreFees })).status()).toBe(200)
      } finally { await release() }
    }
  })

  test('a host saves recurring check-in and checkout restrictions on a phone', async ({ page, baseURL }, testInfo) => {
    test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Writes only to the isolated E2E fixture')
    const tenant = seededTenant('lodging')
    const home = tenant.products['cabin-02']
    if (!home) throw new Error('The lodging fixture is missing its home')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    const endpoint = `/api/editor/organizations/${tenant.organizationId}/products/${home.id}/booking`
    const settings = `/dashboard/${tenant.slug}/calendar/settings/stay?${new URLSearchParams({ product_id: home.id, category: 'availability' })}`
    let saved = false
    try {
      await page.setViewportSize({ width: 375, height: 812 })
      await open(page, settings)
      const row = page.getByTestId('catalog-restricted-check-in-checkout')
      await expect(row).toContainText('Restrict check-in and checkout days')
      await row.click()

      const arrival = page.getByRole('group', { name: 'Restricted check-in', exact: true })
      const departure = page.getByRole('group', { name: 'Restricted checkout', exact: true })
      await expect(arrival.getByRole('checkbox')).toHaveCount(7)
      await expect(departure.getByRole('checkbox')).toHaveCount(7)
      await expect(page.getByTestId('catalog-save')).toBeDisabled()
      await arrival.getByRole('checkbox', { name: 'Sunday', exact: true }).click()
      await departure.getByRole('checkbox', { name: 'Saturday', exact: true }).click()
      const response = page.waitForResponse(result => result.request().method() === 'PUT' && new URL(result.url()).pathname === endpoint)
      await page.getByTestId('catalog-save').click()
      const result = await response
      expect(result.status(), await result.text()).toBe(200)
      saved = true
      await row.click()
      await expect(arrival.getByRole('checkbox', { name: 'Sunday', exact: true })).toBeChecked()
      await expect(departure.getByRole('checkbox', { name: 'Saturday', exact: true })).toBeChecked()
      await captureWholePage(page, testInfo.outputPath('calendar-restricted-weekdays-375.png'))

      const ahead = addLocalDays(tenant.seedDay, 180)
      const sunday = addLocalDays(ahead, (7 - new Date(ahead).getUTCDay()) % 7)
      await open(page, `/dashboard/${tenant.slug}/calendar/nights/arrival?${new URLSearchParams({
        product_ids: JSON.stringify([home.id]), product_id: home.id, view: 'homes',
        date: sunday, from: sunday, to: addLocalDays(sunday, 1),
      })}`)
      const weeklyRule = page.getByTestId(`catalog-closed_to_arrival:${home.id}`)
      await expect(weeklyRule).toContainText('Not allowed · weekly rule')
      await expect(weeklyRule).toBeInViewport()
      await expect(page.getByText('Allow check-in', { exact: true })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('calendar-night-weekly-rule-375.png'), scale: 'css' })
      await weeklyRule.click()
      await expect(arrival.getByRole('checkbox', { name: 'Sunday', exact: true })).toBeChecked()
    } finally {
      try {
        if (saved) expect((await page.request.put(endpoint, { data: { restricted_checkin_weekdays: [], restricted_checkout_weekdays: [] } })).status()).toBe(200)
      } finally { await release() }
    }
  })

  test('task creation uses one form and team messaging names its recipients', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const permissionSheet = page.getByTestId('notification-offer')
    await page.addLocatorHandler(permissionSheet, () => permissionSheet.getByTestId('notification-dismiss').click())
    const todayPath = `/dashboard/${tenant.slug}`
    const tasksPath = `${todayPath}/tasks`
    await page.setViewportSize(PHONE)
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      await open(page, todayPath)
      await page.getByRole('button', { name: 'Add task', exact: true }).click()
      const task = page.getByRole('dialog', { name: 'Add a task', exact: true })
      await expect(task.getByLabel(/^What needs doing/)).toBeVisible()
      const repair = task.getByRole('switch', { name: 'This task is a repair', exact: true })
      await repair.click()
      await expect(task.getByRole('combobox', { name: /^Where/ })).toBeVisible()
      await expect(task.getByRole('combobox', { name: /^Assigned/ })).toHaveCount(1)
      await repair.click()
      const title = 'Review the guest arrival message ' + testInfo.retry
      await task.getByLabel(/^What needs doing/).fill(title)
      // The server makes the task: the form closes as saved, and Today shows the one task.
      const made = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === taskCollectionPath(tenant.organizationId))
      await task.getByTestId('catalog-save').click()
      const created = await made
      expect(created.status()).toBe(201)
      const { task: { id } } = await created.json() as { task: { id: string } }
      await expect(task).toHaveCount(0)
      const item = page.getByTestId(`today-item:task:${id}`)
      const openTask = item.getByRole('link', { name: title, exact: true })
      await page.setViewportSize(WIDE)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect(openTask).toBeVisible()
        await expect(page.getByTestId('today-website')).toHaveCount(0)
        await page.screenshot({ path: testInfo.outputPath(`today-cards-${colorScheme}.png`), fullPage: true })
      }
      await page.setViewportSize(PHONE)
      await page.emulateMedia({ colorScheme: 'light' })
      const todayViews = page.getByTestId('today-views')
      await expect(todayViews.getByTestId('today-ranges')).toBeVisible()
      const tasksEntry = todayViews.getByTestId('today-tasks')
      await expect(tasksEntry).toHaveAttribute('href', tasksPath)
      await expect(tasksEntry).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: testInfo.outputPath('today-tasks-entry-phone.png') })
      await tasksEntry.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === tasksPath)
      const tasksPanel = page.locator('#dashboard-panel-organization-tasks')
      const tasksBody = tasksPanel.getByTestId('tasks-body')
      await expect(tasksBody.getByTestId(`today-item:task:${id}`)).toBeVisible()
      await expect(page).toHaveTitle(`Tasks · ${tenant.name}`)
      const fullTasksHeader = tasksPanel.getByTestId('tasks-header')
      const fullBack = tasksPanel.getByTestId('dashboard-navbar-back').filter({ visible: true })
      const strip = tasksPanel.getByTestId('task-kinds')
      const fullSearchToggle = fullTasksHeader.getByTestId('tasks-search-toggle')
      const fullSearch = tasksPanel.getByTestId('tasks-search')
      const firstTask = tasksBody.getByTestId(/^today-item:task:/).first()
      const firstTaskPosition = () => firstTask.evaluate(card => {
        const { left, top } = card.getBoundingClientRect()
        return { id: card.getAttribute('data-testid'), left, top }
      })
      await expect(firstTask).toBeInViewport()
      await expect(fullBack).toBeInViewport({ ratio: 1 })
      await expect(strip).toBeInViewport({ ratio: 1 })
      await expect(fullSearchToggle).toBeInViewport({ ratio: 1 })
      const fullTitle = fullTasksHeader.getByRole('heading', { name: 'Tasks', exact: true })
      await expect(fullTitle).toHaveText('Tasks')
      await expect(fullTitle).toBeInViewport({ ratio: 1 })
      await expect(fullSearch).toHaveCount(0)
      const expectOneRow = async (...controls: Locator[]) => {
        await page.evaluate(() => document.fonts.ready.then(() => true))
        const boxes = await Promise.all(controls.map(async control => (await control.boundingBox())!))
        const centers = boxes.map(({ y, height }) => y + height / 2)
        expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1)
        boxes.slice(1).forEach((box, index) => expect(boxes[index]!.x + boxes[index]!.width).toBeLessThanOrEqual(box.x))
      }
      await expectOneRow(fullBack, fullTitle, fullSearchToggle)
      const headerBox = (await fullTasksHeader.boundingBox())!
      const stripBox = (await strip.boundingBox())!
      expect(stripBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(stripBox.x).toBeLessThanOrEqual((await fullBack.boundingBox())!.x)
      expect(stripBox.x + stripBox.width).toBeGreaterThanOrEqual(PHONE.width - stripBox.x)
      const beforeSearch = await firstTaskPosition()
      await fullSearchToggle.click()
      await expect(fullSearch).toBeFocused()
      await expect(fullSearch).toHaveValue('')
      await expect(strip).toBeInViewport({ ratio: 1 })
      const inputBox = (await fullSearch.boundingBox())!
      expect(inputBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(inputBox.y + inputBox.height).toBeLessThanOrEqual((await strip.boundingBox())!.y)
      expect(inputBox.x).toBe(stripBox.x)
      expect(inputBox.width).toBe(stripBox.width)
      await expect(firstTask).toBeInViewport()
      expect(await firstTaskPosition()).toEqual({ ...beforeSearch, top: beforeSearch.top + (await strip.boundingBox())!.y - stripBox.y })
      await fullSearchToggle.click()
      await expect(fullSearch).toHaveCount(0)
      await expect(strip).toBeInViewport({ ratio: 1 })
      await expect.poll(firstTaskPosition).toEqual(beforeSearch)

      await open(page, todayPath)
      const filteredPath = `${todayPath}?category=task`
      const taskHeading = page.getByRole('heading', { name: /^You have \d+ tasks?$/ })
      const taskCount = taskHeading.getByRole('link', { name: /^\d+ tasks?$/ })
      await expect(taskCount).toHaveAttribute('href', filteredPath)
      const countLabel = await taskCount.innerText()
      await taskCount.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('today-linked-task-heading-phone.png') })
      await taskCount.focus()
      await expect(taskCount).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(url => url.pathname + url.search === filteredPath)
      const scopedHeader = page.getByTestId('tasks-header')
      const returnToToday = page.locator('#dashboard-panel-today').getByTestId('dashboard-navbar-back').filter({ visible: true })
      const scopedTitle = scopedHeader.getByRole('heading', { name: 'Tasks', exact: true })
      const scopedStrip = page.getByTestId('task-kinds')
      const scopedSearchToggle = scopedHeader.getByTestId('tasks-search-toggle')
      const fullTasks = scopedHeader.getByTestId('today-full-tasks')
      await expect(returnToToday).toHaveAccessibleName('Back')
      await expect(returnToToday).toHaveAttribute('href', todayPath)
      await expect(returnToToday).toBeInViewport({ ratio: 1 })
      await expect(scopedTitle).toBeInViewport({ ratio: 1 })
      await expect(page.getByTestId('today-tasks')).toHaveCount(0)
      await expect(fullTasks).toHaveText('View all')
      await expect(fullTasks).toHaveAttribute('href', tasksPath)
      await expect(fullTasks).toBeInViewport({ ratio: 1 })
      await expect(scopedStrip).toBeInViewport({ ratio: 1 })
      await expect(scopedSearchToggle).toBeInViewport({ ratio: 1 })
      await expectOneRow(returnToToday, scopedTitle, fullTasks, scopedSearchToggle)
      const scopedBox = (await scopedStrip.boundingBox())!
      expect(scopedBox.width).toBe(stripBox.width)
      expect(scopedBox.x).toBe(stripBox.x)
      const scopedHeading = (await scopedHeader.boundingBox())!
      expect(scopedBox.y).toBeGreaterThanOrEqual(scopedHeading.y + scopedHeading.height)
      await expect(scopedStrip.getByTestId('task-kind-all')).toHaveAttribute('aria-selected', 'false')
      await expect(scopedStrip.getByTestId('task-filter-today')).toBeInViewport({ ratio: 1 })
      await expect(scopedStrip.getByTestId('task-kind-maintenance')).toHaveAttribute('href', `/dashboard/${tenant.slug}/tasks?kind=maintenance`)
      await expect(page.getByTestId('today-title')).toHaveText(`You have ${countLabel}`)
      await expect(page.getByTestId('today-schedule').getByTestId(`today-item:task:${id}`)).toBeVisible()
      const detailPath = `/dashboard/${tenant.slug}/tasks/${id}?${new URLSearchParams({ back: filteredPath })}`
      await expect(openTask).toHaveAttribute('href', detailPath)
      await openTask.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('today-filtered-tasks-phone.png') })
      await openTask.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === detailPath)
      const detail = page.locator('#dashboard-panel-organization-task')
      await expect(detail.getByRole('heading', { name: title, exact: true, level: 2 })).toBeVisible()
      await expect(detail.getByRole('link', { name: 'Mark as done', exact: true })).toBeVisible()
      const back = detail.getByRole('link', { name: 'Back', exact: true })
      await expect(back).toHaveAttribute('href', filteredPath)
      await page.screenshot({ path: testInfo.outputPath('today-task-detail-phone.png') })
      await back.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === filteredPath)
      await expect(openTask).toBeVisible()

      const search = page.getByTestId('tasks-search')
      await scopedSearchToggle.click()
      await expect(search).toBeFocused()
      const prefix = title.slice(0, -2)
      await search.fill(prefix)
      const searchParams = new URLSearchParams({ q: prefix, search: '1' })
      const searchedCountPath = `${filteredPath}&${searchParams}`
      const searchedTasksPath = `${tasksPath}?${searchParams}`
      await expect(page).toHaveURL(url => {
        url.searchParams.sort()
        return url.pathname + url.search === searchedCountPath
      })
      await expect(fullTasks).toHaveAttribute('href', searchedTasksPath)
      await expect(fullTasks).toBeInViewport({ ratio: 1 })
      await expect(scopedStrip).toBeInViewport({ ratio: 1 })
      await expectOneRow(returnToToday, scopedTitle, fullTasks, scopedSearchToggle)
      const scopedSearchBox = (await search.boundingBox())!
      expect(scopedSearchBox.width).toBe(scopedBox.width)
      expect(scopedSearchBox.y + scopedSearchBox.height).toBeLessThanOrEqual((await scopedStrip.boundingBox())!.y)
      await search.fill(title)
      await openTask.click()
      await expect(page).toHaveURL(url => url.pathname === tasksPath + '/' + id && url.searchParams.get('back') === filteredPath + '&' + new URLSearchParams({ q: title, search: '1' }))
      await back.click()
      await expect(search).toHaveValue(title)
      await search.clear()
      const emptySearchPath = `${filteredPath}&search=1`
      const emptySearchDetail = `${tasksPath}/${id}?${new URLSearchParams({ back: emptySearchPath })}`
      const taskDocument = new URL(resolveDashboardRoute(emptySearchDetail)!.documentPath, page.url()).href
      // Back must already point to the filtered Today list before the task document arrives.
      const held = Promise.withResolvers<undefined>()
      await page.route(taskDocument, async route => { await held.promise; await route.continue() }, { times: 1 })
      try {
        const [request] = await Promise.all([page.waitForRequest(taskDocument), openTask.click()])
        expect(request.method()).toBe('GET')
        await expect(page).toHaveURL(url => url.pathname === tasksPath + '/' + id && url.searchParams.get('back') === emptySearchPath)
        await expect(back).toHaveAttribute('href', emptySearchPath)
        await back.click()
      } finally { held.resolve(undefined) }
      await expect(page).toHaveURL(url => url.pathname + url.search === emptySearchPath)
      await expect(search).toHaveValue('')
      await search.fill(prefix)
      await expect(fullTasks).toHaveAttribute('href', searchedTasksPath)
      await search.fill(title)
      await fullTasks.click()
      await expect(page).toHaveURL(url => url.pathname === tasksPath && url.searchParams.get('q') === title && url.searchParams.get('search') === '1')
      await expect(fullSearch).toHaveValue(title)
      await expect(tasksBody.getByTestId(`today-item:task:${id}`)).toBeVisible()

      await open(page, filteredPath)
      await returnToToday.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === todayPath)
      await taskCount.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === filteredPath)
      const completed = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `${taskCollectionPath(tenant.organizationId)}/${id}/complete`)
      await item.getByRole('button', { name: 'Mark as done', exact: true }).click()
      const closed = await completed
      expect(closed.status()).toBe(200)
      expect(await closed.json()).toMatchObject({ task: { id, status: 'done' } })
      await expect(item).toHaveCount(0)
    } finally { await release() }
    await open(page, `/dashboard/${tenant.slug}/messages/new`)
    const conversation = page.locator('#dashboard-panel-new-team-conversation')
    await expect(conversation.getByRole('heading', { name: 'Message your team', exact: true })).toBeVisible()
    const teammate = conversation.getByRole('checkbox', { name: 'E2E Demo Owner', exact: true })
    const start = conversation.getByRole('button', { name: 'Start', exact: true })
    await expect(start).toBeDisabled()
    await expect(teammate).toBeVisible()
    await expect(teammate).not.toBeChecked()
    await teammate.click()
    await expect(teammate).toBeChecked()
    await expect(start).toBeEnabled()
  })

  // A service is a Product and the page that shows it: Catalog's Add opens the
  // shared creation form, and Create writes both, bound, through one request.
  test('Catalog adds a service with its page through the one Product editor', async ({ page, baseURL, playwright }, info) => {
    const legal = seededTenant('legal')
    const services = `/dashboard/${legal.slug}`
    const editor = `/api/editor/organizations/${legal.organizationId}`
    await page.setViewportSize(WIDE)
    await page.context().clearCookies()
    await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
    const cleanupRequest = await playwright.request.newContext({ baseURL, storageState: await page.request.storageState() })
    let productId: string | undefined
    let pageId: string | null = null
    const failures: unknown[] = []
    try {
      const initialReads: string[] = []
      const watchInitialRead = (request: import('@playwright/test').Request) => {
        const path = new URL(request.url()).pathname
        if (path === '/api/dashboard/context' || path === '/api/dashboard/catalog') initialReads.push(path)
      }
      page.on('request', watchInitialRead)
      const document = await page.goto(`${services}/products`)
      expect(document?.status()).toBe(200)
      expect(document?.headers()['cache-control']).toContain('no-store')
      const catalog = await embeddedDashboardDocument(page, await document?.text(), `${services}/products`, 'catalog')
      expect(catalog.title).toBe('Catalog')
      await expectPanes(page, ['catalog'])
      expect(initialReads).toEqual([])
      page.off('request', watchInitialRead)
      await page.locator('#dashboard-panel-catalog').getByTestId('dashboard-action-add').click()
      await expect(page).toHaveURL(`${services}/products/new`)
      await page.getByTestId('catalog-service').click()
      await expect(page).toHaveURL(`${services}/products/new?kind=service`)
      const kind = page.locator('#dashboard-panel-product')
      // The name has a step of its own; the introduction follows it, and one commit writes both.
      await expect(page.locator('#dashboard-panel-product').getByRole('heading', { name: 'New practice area', level: 1, exact: true })).toBeVisible()
      const createPracticeArea = kind.getByRole('button', { name: 'Create practice area', exact: true })
      const next = kind.getByRole('button', { name: 'Next', exact: true })
      await expect(next).toBeDisabled()
      await expect(createPracticeArea).toHaveCount(0)
      // The step holds the count and the name, with no sentence and no box around it.
      const nameField = kind.getByRole('textbox', { name: 'Name', exact: true })
      await expect(kind.getByText('240/240 available', { exact: true })).toBeVisible()
      await expect(kind.getByText(/clients will recognize/)).toHaveCount(0)
      await expect(nameField).toHaveAttribute('placeholder', 'Name')
      await expect(nameField).toHaveCSS('border-top-width', '0px')
      await expect(nameField).toHaveCSS('border-left-width', '0px')
      await expect(kind.getByRole('textbox', { name: 'Short description', exact: true })).toHaveCount(0)
      await expect(kind.getByText('This field is required', { exact: true })).toHaveCount(0)
      await page.setViewportSize({ width: 375, height: 844 })
      await captureWholePage(page, info.outputPath('menu-parity-practice-area-pristine-375.png'))
      await page.setViewportSize(WIDE)
      const name = `E2E Service ${Date.now().toString(36)}`
      const description = 'An authored legal practice introduction supplied during creation.'
      await page.getByRole('textbox', { name: 'Name' }).fill(name)
      // A double tap on Next only opens the next step, and one on its Back only returns: neither creates the practice area nor leaves the form.
      // The header's Close is what leaves it, from any step, and creates nothing.
      await next.dblclick()
      const introduction = kind.getByRole('textbox', { name: 'Short description', exact: true })
      await expect(introduction).toBeVisible()
      // The photo, the description and the price can each be left out, and each says so.
      await expect(kind.getByText('Optional', { exact: true })).toHaveCount(3)
      await page.setViewportSize(EVIDENCE_PHONE)
      await captureWholePage(page, info.outputPath('menu-parity-practice-area-details-375.png'))
      await page.setViewportSize(WIDE)
      await kind.getByRole('button', { name: 'Back', exact: true }).dblclick()
      await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(name)
      await next.dblclick()
      await expect(introduction).toBeVisible()
      await expect(createPracticeArea).toBeEnabled()
      await kind.getByRole('link', { name: 'Close', exact: true }).click()
      await expect(page).toHaveURL(`${services}/products`)
      await expect(kind).toHaveCount(0)
      const untouched = await page.request.get(`/api/dashboard/catalog?${new URLSearchParams({ org: legal.slug, document: 'true', pagination: 'grid', kind: 'service', q: name })}`)
      expect(untouched.status()).toBe(200)
      expect(catalogScreenDocumentSchema.parse(await untouched.json()).cards).toEqual([])
      await page.locator('#dashboard-panel-catalog').getByTestId('dashboard-action-add').click()
      await page.getByTestId('catalog-service').click()
      await page.getByRole('textbox', { name: 'Name' }).fill(name)
      await next.click()
      await kind.getByRole('textbox', { name: 'Short description', exact: true }).fill(description)
      const created = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products` && response.request().method() === 'POST')
      await expect(createPracticeArea).toBeEnabled()
      await createPracticeArea.click()
      const response = await created
      expect(response.status(), await response.text()).toBe(201)
      const request = response.request().postDataJSON() as { idempotency_key?: string }
      expect(request.idempotency_key).toBeTruthy()
      const createdProduct = (await response.json() as { product: Product }).product
      productId = createdProduct.id
      pageId = createdProduct.page?.id ?? null
      // The new practice area opens on its overview, with no concern chosen yet.
      await expect(page).toHaveURL(`${services}/products/${productId}`)
      await expectPanes(page, ['product'])
      await page.locator('#dashboard-panel-product').getByTestId('catalog-name').click()
      await expect(page).toHaveURL(`${services}/products/${productId}/name`)
      await expectPanes(page, ['product', 'product-name'])
      // Read back through other paths than the one that wrote it.
      const productRead = await page.request.get(`${editor}/products/${productId}`)
      expect(productRead.status(), await productRead.text()).toBe(200)
      const product = (await productRead.json() as { product: Product }).product
      expect(product).toMatchObject({ kind: 'service', active: false, name, description, publications: [{ published: false }], booking: null })
      expect(product.variants).toHaveLength(1)
      expect(product.page).toMatchObject({ title: name })
      expect(product.page?.path).toMatch(/^\/services\/e2e-service-/)
      pageId = product.page!.id
      const { page: bound, preview_token: pagePreviewToken } = await (await page.request.get(`${editor}/pages/${pageId}`)).json() as { page: { product_id: string | null }; preview_token: string }
      expect(bound.product_id).toBe(productId)
      const cards = page.locator('#dashboard-panel-product')
      await expect(page.locator('#dashboard-panel-product').getByRole('heading', { name: 'Practice area editor', exact: true })).toBeVisible()
      await expect(cards.getByTestId('catalog-assignment')).toHaveCount(0)
      await expect(cards.getByTestId('catalog-booking')).toHaveCount(0)
      await expect(cards.getByTestId('catalog-price')).toHaveCount(0)
      await expect(cards.getByTestId('catalog-locations')).toHaveCount(0)
      const renamed = `${name} revised`
      const nameLeaf = page.locator('#dashboard-panel-product-name')
      // A name is shown whole: its box grows as the words wrap onto further lines and shrinks again when they are deleted.
      const nameBox = nameLeaf.getByRole('textbox', { name: 'Name', exact: true })
      const boxHeight = async () => (await nameBox.boundingBox())!.height
      await nameBox.fill('Wills')
      const oneLine = await boxHeight()
      await nameBox.fill('Estate planning, wills, trusts and probate administration for families, executors and beneficiaries across every county of the state and beyond its borders too')
      await expect.poll(boxHeight).toBeGreaterThan(oneLine + 30)
      await nameBox.fill('Wills')
      await expect.poll(boxHeight).toBe(oneLine)
      await nameLeaf.getByRole('textbox', { name: 'Name', exact: true }).fill(renamed)
      await expect(cards.getByTestId('catalog-name')).toContainText(name)
      await expect(cards.getByTestId('catalog-name')).not.toContainText(renamed)
      const outgoingNameInput = await nameLeaf.getByRole('textbox', { name: 'Name', exact: true }).elementHandle()
      expect(outgoingNameInput).not.toBeNull()
      await nameLeaf.getByRole('button', { name: 'Cancel', exact: true }).click()
      // Cancel closes the leaf and leaves the editor's rows, with nothing reopened in its place.
      await outgoingNameInput!.waitForElementState('hidden')
      await expect(page).toHaveURL(`${services}/products/${productId}`)
      await expectPanes(page, ['product'])
      await expect(cards.getByTestId('catalog-name')).toContainText(name)
      await cards.getByTestId('catalog-name').click()
      await expect(page).toHaveURL(`${services}/products/${productId}/name`)
      await expect(nameLeaf.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible()
      await expect(nameLeaf.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name)
      await nameLeaf.getByRole('textbox', { name: 'Name', exact: true }).fill(renamed)
      const renamedResponse = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products/${productId}` && response.request().method() === 'PATCH')
      await nameLeaf.getByRole('button', { name: 'Save', exact: true }).click()
      const renameSaved = await renamedResponse
      expect(renameSaved.status()).toBe(200)
      expect(renameSaved.request().postDataJSON()).toMatchObject({ name: renamed })
      await expect(cards.getByTestId('catalog-name')).toContainText(renamed)
      const renamedRead = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_product', args: { organization_id: seededTenant('legal').organizationId, product_id: productId } })
      expect(renamedRead.status(), await renamedRead.text()).toBe(200)
      expect(mcpData<{ product: Product }>(await renamedRead.json()).product).toMatchObject({ name: renamed, slug: product.slug, page: { id: pageId, path: product.page!.path, title: name } })

      await page.locator('#dashboard-panel-product').getByRole('button', { name: 'Add detail', exact: true }).click()
      await expect(page.getByRole('menuitem', { name: 'Consultation pricing', exact: true })).toHaveAttribute('href', `${services}/products/${productId}/price`)
      await page.getByRole('menuitem', { name: 'Set up consultations', exact: true }).click()
      await expect(page).toHaveURL(`${services}/products/${productId}/booking`)
      const consultationSetup = page.locator('#dashboard-panel-product-booking')
      // Setting up consultations is one form: nobody is chosen to take them yet, and there is nothing to save until someone is.
      await expect(consultationSetup.getByRole('heading', { name: 'Consultation calendar', exact: true })).toBeVisible()
      await expect(consultationSetup.getByRole('radio').first()).toBeVisible()
      await expect(consultationSetup.getByRole('radio', { checked: true })).toHaveCount(0)
      await expect(consultationSetup.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
      await expect(consultationSetup.getByText('This field is required', { exact: true })).toHaveCount(0)
      await page.setViewportSize({ width: 375, height: 844 })
      await page.screenshot({ path: info.outputPath('menu-parity-consultation-pristine-375.png'), animations: 'disabled' })
      await page.setViewportSize(WIDE)

      const officesRead = await page.request.get('/api/dashboard/locations', { params: { org: 'harbor-legal-aid', organization: 'true', status: 'all' } })
      expect(officesRead.status(), await officesRead.text()).toBe(200)
      const officeIndexRead = await officesRead.json()
      expect(officeIndexRead).toMatchObject({ title: 'Offices', can_create: true })
      const office = (officeIndexRead.locations as Array<{ status: string; title: string }>).find(location => location.status === 'active')
      expect(office, 'the firm has an authored active office').toBeDefined()
      await open(page, `${services}/products/${productId}/name`)
      await page.locator('#dashboard-panel-product').getByRole('button', { name: 'Add detail', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Offices', exact: true }).click()
      await expect(page).toHaveURL(`${services}/products/${productId}/locations`)
      await page.locator('#dashboard-panel-product-locations').getByRole('link', { name: `${office!.title} Not offered here`, exact: true }).click()
      const officeLeaf = page.locator('#dashboard-panel-product-location')
      await officeLeaf.getByRole('switch', { name: 'Show at this office', exact: true }).check()
      await officeLeaf.getByRole('switch', { name: 'Available at this office', exact: true }).check()
      const officeSaved = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products/${productId}/locations/${encodeURIComponent(office!.id)}` && response.request().method() === 'PUT')
      await officeLeaf.getByRole('button', { name: 'Save', exact: true }).click()
      expect((await officeSaved).status()).toBe(200)
      const officeReadback = await page.request.get(`${editor}/products/${productId}`)
      expect(officeReadback.status(), await officeReadback.text()).toBe(200)
      expect((await officeReadback.json() as { product: Product }).product.locations).toEqual([{ location_id: office!.id, active: true, published: true }])
      await expect(cards.getByTestId('catalog-locations')).toContainText(office!.title)

      // The Office hub counts actual assignments even when Legal has no Menu
      // presentation. Compare its complete read with the independent catalog.
      const catalogRead = await page.request.get(`${editor}/products`)
      expect(catalogRead.status(), await catalogRead.text()).toBe(200)
      const officeProducts = (await catalogRead.json() as { products: Product[] }).products.filter(product => product.locations.some(location => location.location_id === office!.id))
      expect(officeProducts.some(product => product.id === productId)).toBe(true)
      const overviewPath = '/api/dashboard/locations'
      await open(page, `${services}/locations`)
      const offices = page.locator('#dashboard-panel-locations')
      await expect(offices.getByRole('link', { name: 'Add office', exact: true })).toHaveAttribute('href', `${services}/locations/new`)
      const officeAddress = office!.address?.addressLines?.filter(line => line.trim()).join(', ')
      await offices.getByRole('link', { name: `${office!.title} ${officeAddress || 'Address not set'}`, exact: true }).click()
      const overviewResponse = await page.request.get(overviewPath, { params: { org: seededTenant('legal').slug, view: 'editor', location_slug: office!.slug } })
      expect(overviewResponse.status(), await overviewResponse.text()).toBe(200)
      expect((await overviewResponse.json() as { catalog: CatalogCounts }).catalog).toEqual(countCatalog(officeProducts))
      const officeIndex = page.locator('#dashboard-panel-location-index')
      await expect(officeIndex.getByRole('heading', { name: office!.title, exact: true })).toBeVisible()
      await expect(officeIndex.getByRole('link', { name: `Name ${office!.title}`, exact: true })).toBeVisible()
      await expect(officeIndex.getByText('Failed to load location overview', { exact: true })).toHaveCount(0)
      // A closure saved from its screen is the location's stored exception, read back through the overview; its own screen removes it.
      const storedExceptions = async () => ((await (await page.request.get(overviewPath, { params: { org: seededTenant('legal').slug, view: 'editor', location_slug: office!.slug } })).json()) as { location: { location: { special_hours: unknown[] | null } } }).location.location.special_hours ?? []
      const exceptionsBefore = await storedExceptions()
      await open(page, `${services}/locations/${office!.slug}/hours/exceptions/new-closure`)
      const closureScreen = page.locator('#dashboard-panel-location-hours-exception')
      // The month opens on the office's today. Each arrow is named for the month it shows: a year on while a year or more remains, then a month on.
      await closureScreen.getByRole('button', { name: 'Closed from', exact: true }).click()
      const monthName = (at: number) => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(Math.floor(at / 12), at % 12, 1)))
      const target = 2031 * 12
      for (;;) {
        const shown = await page.getByRole('heading', { name: /^[A-Z][a-z]+ \d{4}$/ }).innerText()
        const [name, year] = shown.split(' ')
        const at = Number(year) * 12 + Array.from({ length: 12 }, (_, month) => monthName(2000 * 12 + month).split(' ')[0]).indexOf(name!)
        if (at === target) break
        await page.getByRole('button', { name: monthName(at + (target - at >= 12 ? 12 : 1)), exact: true }).click()
      }
      await page.getByTestId('date-2031-01-15').click()
      await page.setViewportSize(EVIDENCE_PHONE)
      await captureWholePage(page, info.outputPath('menu-parity-closure-375.png'))
      await page.setViewportSize(WIDE)
      await closureScreen.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page).toHaveURL(`${services}/locations/${office!.slug}/hours/exceptions`)
      expect(await storedExceptions()).toEqual([...exceptionsBefore, { kind: 'closure', starts_on: '2031-01-15', ends_on: null, note: null }])
      await open(page, `${services}/locations/${office!.slug}/hours/exceptions/${exceptionsBefore.length}`)
      await page.locator('#dashboard-panel-location-hours-exception').getByRole('button', { name: 'Remove exception', exact: true }).click()
      await expect(page).toHaveURL(`${services}/locations/${office!.slug}/hours/exceptions`)
      expect(await storedExceptions()).toEqual(exceptionsBefore)
      // The office's media on a phone: the library is one sheet over the media sheet, reaching the bottom over its Save with the page dimmed behind it.
      await page.setViewportSize({ width: 375, height: 844 })
      await open(page, `${services}/locations/${office!.slug}/photos`)
      const media = page.locator('#dashboard-panel-location-photos')
      await media.getByRole('button', { name: 'Browse your media library', exact: true }).click()
      const library = page.getByTestId('media-library')
      await expect(library.getByRole('heading', { name: 'Browse your media library', exact: true })).toBeVisible()
      await expect.poll(async () => { const box = await library.boundingBox(); return box && Math.round(box.y + box.height) }).toBe(844)
      await page.screenshot({ path: info.outputPath('location-media-library-375.png'), animations: 'disabled' })
      await library.getByRole('button', { name: 'The conference room', exact: true }).click()
      await expect(library).toHaveCount(0)
      await media.getByRole('button', { name: 'Browse your media library', exact: true }).click()
      await library.getByRole('button', { name: 'The library', exact: true }).click()
      await expect(library).toHaveCount(0)
      // Removing some of the photos keeps the manage mode open, so the first Done closes it.
      const photos = media.getByRole('checkbox')
      await media.getByRole('button', { name: 'Select media', exact: true }).click()
      const before = await photos.count()
      await photos.last().click()
      await media.getByRole('button', { name: 'Remove selected photos', exact: true }).click()
      await expect(photos).toHaveCount(before - 1)
      await media.getByRole('button', { name: 'Done', exact: true }).click()
      await expect(media.getByRole('button', { name: 'Select media', exact: true })).toBeVisible()
      await expect(media.getByRole('button', { name: 'Remove selected photos', exact: true })).toHaveCount(0)
      await media.getByRole('button', { name: 'Cancel', exact: true }).click()
      await page.setViewportSize(WIDE)
      await open(page, `${services}/products/${productId}/locations/${office!.id}`)
      await expect(officeLeaf.getByRole('switch', { name: 'Show at this office', exact: true })).toBeChecked()
      await expect(officeLeaf.getByRole('switch', { name: 'Available at this office', exact: true })).toBeChecked()

      await open(page, `${services}/products/${productId}/name`)
      await page.locator('#dashboard-panel-product').getByRole('link', { name: 'View', exact: true }).click()
      const preview = page.getByRole('dialog', { name: 'Legal Services preview', exact: true })
      const frame = preview.getByTestId('content-preview-frame')
      await expect(frame).toHaveAttribute('src', new RegExp(`${product.page!.path.replaceAll('/', '\\/')}\\?preview_token=`))
      const listing = frame.contentFrame().getByRole('heading', { name: renamed, level: 1, exact: true })
      await expect(listing).toBeVisible()
      await expect(preview.getByTestId('preview-share')).toHaveCount(0)
      // The signed preview renders the saved practice area. A visitor without
      // the preview token still cannot load the unpublished page.
      const publicURL = new URL((await frame.getAttribute('src'))!)
      const signedURL = new URL(publicURL)
      expect(Boolean(pagePreviewToken) && signedURL.searchParams.get('preview_token') === pagePreviewToken).toBe(true)
      publicURL.searchParams.delete('preview_token')
      const anonymous = await playwright.request.newContext()
      try {
        const response = await readLocalTenant(anonymous, legal.subdomain, publicURL)
        expect(response.status()).toBe(404)
        expect(await response.text()).not.toContain(renamed)
        const signed = await readLocalTenant(anonymous, legal.subdomain, signedURL)
        expect(signed.status()).toBe(200)
        expect(await signed.text()).toContain(renamed)
        expect(signed.headers()['cache-control']).toContain('no-store')
      } finally {
        await anonymous.dispose()
      }
      await expect(preview.getByRole('tab', { name: 'Desktop view', exact: true })).toHaveAttribute('aria-selected', 'true')
      await preview.getByRole('tab', { name: 'Mobile view', exact: true }).click()
      await expect(page).toHaveURL(url => url.searchParams.get('previewViewport') === 'mobile')
      await expect(preview.getByRole('tab', { name: 'Mobile view', exact: true })).toHaveAttribute('aria-selected', 'true')
      await expect(preview.getByRole('tab', { name: 'Desktop view', exact: true })).toHaveAttribute('aria-selected', 'false')
      await page.reload()
      await expect(preview.getByRole('tab', { name: 'Mobile view', exact: true })).toHaveAttribute('aria-selected', 'true')
      await expect(frame).toHaveCSS('max-width', '390px')
      await page.setViewportSize(PHONE)
      await expect(listing).toBeVisible()
      await preview.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(preview).toHaveCount(0)
      await page.setViewportSize(WIDE)
      await page.locator('#dashboard-panel-product').getByTestId('dashboard-navbar-back').click()
      await expect(page).toHaveURL(`${services}/products`)
      await expectPanes(page, ['catalog'])
      const catalogService = page.getByTestId('catalog-grid').getByTestId(`selector-item-${productId}`)
      await expect(catalogService).toHaveAttribute('href', `${services}/products/${productId}`)
      await expect(catalogService).toContainText(renamed)
      await expect(catalogService).toContainText('Add a photo')
      await expect(catalogService).toHaveAccessibleName(/ Unlisted$/)
      await page.screenshot({ path: info.outputPath('catalog-paged-offerings.png'), animations: 'disabled' })
      await expect(catalogService).toContainText('No price set')
      await expect(catalogService).toContainText(office!.title)
      await catalogService.click()
      // The editor opens on its rows, with no concern chosen, as when the service was made.
      await expect(page).toHaveURL(`${services}/products/${productId}`)
      await expectPanes(page, ['product'])
      const listingStatus = page.locator('#dashboard-panel-product').getByTestId('catalog-publication')
      await expect(listingStatus).toContainText('Unlisted')
      await expect(listingStatus.getByTestId('catalog-channel-website')).toHaveAccessibleName('Your website, Unlisted')
      await listingStatus.scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath('catalog-paged-offering-editor.png'), animations: 'disabled' })
      // MCP reads the same pair, and the editor URL it hands an agent opens this record.
      const viaMcp = mcpData<{ product: { page: { id: string; path: string } | null; admin_edit_url: string | null } }>(await (await mcpRequest(page.request, baseURL!, {
        method: 'tools/call', toolName: 'get_product', args: { organization_id: seededTenant('legal').organizationId, product_id: productId },
      })).json()).product
      expect(viaMcp.page).toMatchObject({ id: pageId, path: product.page!.path })
      expect(viaMcp.admin_edit_url).toBe(`${services}/products/${productId}`)
      await open(page, viaMcp.admin_edit_url!)
      await expect(page.locator('#dashboard-panel-product')).toContainText(renamed)

      // Its Page content row opens the page in Pages, the one page editor.
      await page.locator('#dashboard-panel-product').getByTestId('catalog-page').click()
      await expect(page).toHaveURL(new RegExp(`${services}/website/pages/${pageId}`))
      await expect(page.locator('#dashboard-panel-organization-page')).toContainText(name)

      await page.setViewportSize(EVIDENCE_PHONE)
      await open(page, `${services}/products/${productId}`)
      await page.locator('#dashboard-panel-product').getByTestId('catalog-remove').click()
      const removal = page.getByRole('dialog', { name: `Remove ${renamed}`, exact: true })
      await expect(removal).toBeVisible()
      await saveDashboardFixesEvidence(page, info, 'website-catalog-remove-375.png')
      const deleted = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products/${productId}` && response.request().method() === 'DELETE')
      await removal.getByTestId('catalog-confirm').click()
      const responseToDelete = await deleted
      expect(responseToDelete.status(), await responseToDelete.text()).toBe(200)
      const deletedProductPath = `${editor}/products/${productId}`
      const deletedPagePath = `${editor}/pages/${pageId}`
      productId = undefined
      pageId = null
      await expect(page).toHaveURL(`${services}/products`)
      expect((await cleanupRequest.get(deletedProductPath)).status()).toBe(404)
      expect((await cleanupRequest.get(deletedPagePath)).status()).toBe(404)
      expect((await readLocalTenant(cleanupRequest, legal.subdomain, signedURL)).status()).toBe(404)
    } catch (error) { failures.push(error) }
    finally {
      // Leave the editor before deleting its page through the independent cleanup client.
      try { await page.close() }
      catch (error) { failures.push(error) }
      try {
        if (pageId) {
          const read = await cleanupRequest.get(`${editor}/pages/${pageId}`)
          expect(read.status(), await read.text()).toBe(200)
          const current = (await read.json() as { page: { document: { updated_at: string } } }).page
          const removedPage = await cleanupRequest.delete(`${editor}/pages/${pageId}`, { data: { updated_at: current.document.updated_at } })
          expect(removedPage.status(), await removedPage.text()).toBe(200)
          const removedRead = await cleanupRequest.get(`${editor}/pages/${pageId}`)
          expect(removedRead.status(), await removedRead.text()).toBe(404)
        }
      } catch (error) { failures.push(error) }
      try {
        if (productId) {
          const removed = await cleanupRequest.delete(`${editor}/products/${productId}`)
          expect(removed.status(), await removed.text()).toBe(200)
          const removedRead = await cleanupRequest.get(`${editor}/products/${productId}`)
          expect(removedRead.status(), await removedRead.text()).toBe(404)
        }
      } catch (error) { failures.push(error) }
      try { await cleanupRequest.dispose() }
      catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'Legal Product creation or cleanup failed')
  })
})

test('Unread changes in place, preserves loaded pages and excludes a known read conversation', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await dismissPreviewToolbar(page)
  await page.setViewportSize({ width: 375, height: 812 })
  const today = tenant.seedDay
  const bookingsResponse = await page.request.get('/api/dashboard/bookings/calendar', { params: { org: tenant.slug, view: 'all_homes', unit: 'nights', product_ids: JSON.stringify([tenant.products['cabin-05']!.id, tenant.products['cabin-60']!.id]), from: addLocalDays(today, -1), to: addLocalDays(today, 10) } })
  expect(bookingsResponse.status()).toBe(200)
  const { bookings } = homeCalendarWindowSchema.parse(await bookingsResponse.json())
  const read = bookings.find(booking => booking.product_id === tenant.products['cabin-05']!.id)!.conversation_id!
  // A clean's row: the home and the stay's dates, the work as its title, then its checkout.
  const nadia = bookings.find(booking => booking.product_id === tenant.products['cabin-60']!.id)!
  // The job is addressed to its cleaner, so it is not unread to the host signed in here.
  const clean = page.getByRole('link', { name: 'Clean up after Nadia’s group of 2', exact: true })
  const expectCleanRow = async () => {
    await expect(clean.locator('[data-testid^="inbox-about:"]')).toHaveText(`Cabin 60 · ${formatCalendarRange(nadia.check_in_date, nadia.check_out_date, 'en')}`)
    await expect(clean.locator('[data-testid^="inbox-name:"]')).toHaveText('Clean up after Nadia’s group of 2')
    await expect(clean.locator('[data-testid^="inbox-preview:"]')).toHaveText(`Checkout: ${formatCalendarDate(nadia.check_out_date, 'en', { month: 'short', day: 'numeric' })}, 11:00 AM`)
  }
  // A job of a home with no photo draws its art, which the page asks for before the app runs.
  await page.goto(`/dashboard/${tenant.slug}/messages?kind=jobs`)
  await expect(page.locator('head link[rel="preload"][as="image"][href="/images/empty-states/homes.webp"]')).toHaveCount(1)
  await page.goto(`/dashboard/${tenant.slug}/messages?kind=all`)
  const rows = page.locator('[data-testid^="inbox-open:"]')
  await expect(rows.first()).toBeVisible()
  while (await page.getByTestId('inbox-more').count()) {
    const count = await rows.count()
    await page.getByTestId('inbox-more').click()
    await expect.poll(() => rows.count()).toBeGreaterThan(count)
  }
  const loaded = await rows.evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')))
  expect(loaded.length).toBeGreaterThan(15)
  await expect(page.getByTestId(`inbox-open:${read}`)).toContainText('Eva’s group of 2')
  await expectCleanRow()
  const pane = page.locator('#dashboard-panel-organization-messages')
  const scroller = await pane.evaluateHandle(root => [...root.querySelectorAll<HTMLElement>('div')].find(element => element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)))
  await scroller.evaluate(async element => { if (!element) throw new Error('Inbox has no scroll container'); element.scrollTop = 450; element.dispatchEvent(new Event('scroll')); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
  await expect.poll(() => scroller.evaluate(element => element!.scrollTop)).toBe(450)
  await pane.evaluate(root => {
    const state = window as unknown as { inboxSpinnerSeen: boolean }; state.inboxSpinnerSeen = false
    new MutationObserver(() => { if (root.querySelector('[role="progressbar"]')) state.inboxSpinnerSeen = true }).observe(root, { childList: true, subtree: true })
  })
  // Dispatch the filter gesture without Playwright scrolling its off-screen control into view.
  await page.getByTestId('inbox-unread').dispatchEvent('click')
  await expect(page.getByTestId(`inbox-open:${read}`)).toHaveCount(0)
  await expect(clean).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-unread-375.png') })
  await page.getByTestId('inbox-filter-all').dispatchEvent('click')
  await expect(rows).toHaveCount(loaded.length)
  expect(await rows.evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')))).toEqual(loaded)
  expect(await page.evaluate(() => (window as unknown as { inboxSpinnerSeen: boolean }).inboxSpinnerSeen)).toBe(false)
  // The filters in order; a clean's conversation is under Jobs and not Team.
  await expect(page.locator('[data-testid^="inbox-filter-"], [data-testid="inbox-unread"]')).toHaveText(['All', 'Unread', 'Guests', 'Support', 'Team', 'Jobs'])
  await page.getByTestId('inbox-filter-jobs').click()
  await expectCleanRow()
  await page.screenshot({ path: testInfo.outputPath('messages-jobs-375.png') })
  await page.getByTestId('inbox-filter-team').click()
  await expect(page).toHaveURL(`/dashboard/${tenant.slug}/messages?kind=team`)
  await expect(clean).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('messages-team-375.png') })
  // A clean's conversation says who is in it, and who can be added.
  await page.getByTestId('inbox-filter-jobs').click()
  await clean.click()
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  // A trial click waits until the sheet has stopped moving.
  await page.getByTestId('conversation-details').getByText('Mute this conversation', { exact: true }).click({ trial: true })
  await page.screenshot({ path: testInfo.outputPath('messages-details-375.png') })
})

test('a stay with no guest email asks for it in Today, and its check-in instructions go once it is added', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  let bookingId: string | undefined
  try {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.setExtraHTTPHeaders({ 'x-blawby-timezone': tenant.timezone })
    await page.addLocatorHandler(page.getByTestId('notification-offer'), sheet => sheet.getByTestId('notification-dismiss').click())
    const now = new Date()
    const today = localDateAt(now, tenant.timezone)
    // The seeded home arrives at 15:00; instructions are due the day before at 10:00.
    const arrival = addLocalDays(today, localPartsAt(now, tenant.timezone).hour >= 10 ? 1 : 0)
    const home = tenant.products['cabin-02']!
    const created = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
      product_id: home.id, check_in_date: arrival, check_out_date: addLocalDays(arrival, 1), guest_name: 'Clara Weiss', adults: 1, children: 0, infants: 0,
      total_minor: 10_000, idempotency_key: crypto.randomUUID(),
    } })
    expect(created.status(), await created.text()).toBe(201)
    bookingId = (await created.json()).booking.booking_id
    const saved = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: tenant.slug } })
    expect(saved.status()).toBe(200)
    const conversationId = (await saved.json()).booking.conversation_id as string
    expect(conversationId).toBeTruthy()
    const outbox = async () => {
      const response = await page.request.get('/api/dashboard/scheduled-guest-messages', { params: { org: tenant.slug, product_id: home.id, limit: 100, offset: 0 } })
      expect(response.status(), await response.text()).toBe(200)
      const { messages } = await response.json() as { messages: Array<{ booking_id: string; template_title: string; status: string }> }
      return messages.filter(item => item.booking_id === bookingId).map(({ template_title, status }) => ({ template_title, status }))
    }
    const card = page.locator('[data-testid^="today-item:task:"]').filter({ hasText: 'Add Clara’s email' })
    await expect(async () => {
      await page.goto(`/dashboard/${tenant.slug}`)
      await expect(card).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 30_000 })
    await expect(card).toContainText('Add email')
    await expect(card).toContainText('Check-in instructions')
    expect(await outbox()).toEqual([])
    await card.scrollIntoViewIfNeeded()
    await captureWholePage(page, testInfo.outputPath('today-add-email-375.png'))
    await card.getByText('Add email', { exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/bookings/${bookingId}/guest`))
    await page.locator('#dashboard-panel-booking-guest').getByTestId('dashboard-navbar-close').click()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}`)
    await card.getByText('Add email', { exact: true }).click()
    await page.getByLabel(/^Email/).fill('clara.weiss@playwright.example')
    await page.getByTestId('catalog-save').click()
    // Saving returns to Today, where the card was opened.
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}`)
    await expect.poll(outbox, { timeout: 30_000 }).toEqual([{ template_title: 'Check-in instructions', status: 'sent' }])
    await page.goto(`/dashboard/${tenant.slug}/messages/${conversationId}`)
    await expect(page.getByTestId('conversation-failed-send')).toHaveCount(0)
    await page.goto(`/dashboard/${tenant.slug}`)
    await expect(page.locator('[data-testid^="today-item:"]').first()).toBeVisible()
    await expect(card).toHaveCount(0)
  } finally {
    try {
      if (bookingId) {
        const read = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: tenant.slug } })
        expect(read.status()).toBe(200)
        const { booking } = await read.json()
        const cancelled = await page.request.post(`/api/dashboard/bookings/${bookingId}/cancel`, { params: { org: tenant.slug }, data: { version: booking.version } })
        expect(cancelled.status(), await cancelled.text()).toBe(200)
        const persisted = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: tenant.slug } })
        expect(persisted.status()).toBe(200)
        expect((await persisted.json()).booking.status).toBe('cancelled')
      }
    } finally { await release() }
  }
})

test('a failed automatic message is marked in Messages, dismissed from its row and sent again', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const params = { org: tenant.slug }
  const home = tenant.products['cabin-02']!
  const locationApi = `/api/dashboard/locations/${tenant.locations.cove!.id}`
  let phone: string | undefined
  let template: { id: string; version: number } | undefined
  let bookingId: string | undefined
  try {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.setExtraHTTPHeaders({ 'x-blawby-timezone': tenant.timezone })
    await page.addLocatorHandler(page.getByTestId('notification-offer'), sheet => sheet.getByTestId('notification-dismiss').click())
    const location = await page.request.get(locationApi, { params })
    expect(location.status(), await location.text()).toBe(200)
    phone = (await location.json()).location.phone as string
    expect(phone).toBeTruthy()
    const saved = await page.request.post('/api/dashboard/message-templates', { params, data: {
      title: `Arrival phone ${Date.now()}`, body: 'Call {{contact_phone}} when you arrive.', schedule: { trigger: 'booking_received', delay_minutes: 0, product_ids: [home.id] },
    } })
    expect(saved.status(), await saved.text()).toBe(201)
    template = (await saved.json()).template
    const title = (await saved.json()).template.title as string
    // With no phone to give, the message cannot be filled when it falls due.
    const cleared = await page.request.patch(locationApi, { params, data: { phone: null } })
    expect(cleared.status(), await cleared.text()).toBe(200)
    const arrival = addLocalDays(localDateAt(new Date(), tenant.timezone), 20)
    const created = await page.request.post('/api/dashboard/bookings', { params, data: {
      product_id: home.id, check_in_date: arrival, check_out_date: addLocalDays(arrival, 1), guest_name: 'Nora Quinn', guest_email: 'nora.quinn@playwright.example',
      adults: 1, children: 0, infants: 0, total_minor: 10_000, idempotency_key: crypto.randomUUID(),
    } })
    expect(created.status(), await created.text()).toBe(201)
    bookingId = (await created.json()).booking.booking_id
    const read = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params })
    expect(read.status()).toBe(200)
    const conversationId = (await read.json()).booking.conversation_id as string
    const status = async () => {
      const response = await page.request.get('/api/dashboard/scheduled-guest-messages', { params: { ...params, product_id: home.id, limit: 100, offset: 0 } })
      expect(response.status(), await response.text()).toBe(200)
      const { messages } = await response.json() as { messages: Array<{ booking_id: string; template_title: string; status: string }> }
      return messages.find(item => item.booking_id === bookingId && item.template_title === title)?.status
    }
    await expect.poll(status, { timeout: 30_000 }).toBe('failed')
    const messagesPath = `/dashboard/${tenant.slug}/messages`
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`${messagesPath}?q=Nora`)
      await expect(page.getByTestId(`inbox-not-delivered:${conversationId}`)).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`not-delivered-inbox-${width}.png`) })
      await page.getByTestId(`inbox-open:${conversationId}`).click()
      await expect(page.getByTestId('conversation-not-delivered')).toContainText('Not delivered')
      await page.screenshot({ path: testInfo.outputPath(`not-delivered-conversation-${width}.png`) })
    }
    await page.goto(`${messagesPath}?q=Nora`)
    await page.getByTestId(`inbox-actions:${conversationId}`).click()
    await page.getByRole('menuitem', { name: 'Dismiss', exact: true }).click()
    await expect(page.getByTestId(`inbox-not-delivered:${conversationId}`)).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId(`inbox-open:${conversationId}`)).toBeVisible()
    await expect(page.getByTestId(`inbox-not-delivered:${conversationId}`)).toHaveCount(0)
    const restored = await page.request.patch(locationApi, { params, data: { phone } })
    expect(restored.status(), await restored.text()).toBe(200)
    await page.goto(`${messagesPath}/${conversationId}`)
    await page.getByTestId('conversation-not-delivered').getByRole('button').click()
    await page.getByTestId('conversation-try-again').click()
    await expect.poll(status, { timeout: 30_000 }).toBe('sent')
    await expect(page.getByTestId('conversation-failed-send')).toHaveCount(0)
  } finally {
    try {
      if (phone) {
        expect((await page.request.patch(locationApi, { params, data: { phone } })).status()).toBe(200)
        expect((await (await page.request.get(locationApi, { params })).json()).location.phone).toBe(phone)
      }
      if (template) {
        const removed = await page.request.delete(`/api/dashboard/message-templates/${template.id}`, { params, data: { version: template.version } })
        expect(removed.status(), await removed.text()).toBe(200)
        expect((await page.request.get(`/api/dashboard/message-templates/${template.id}`, { params })).status()).toBe(404)
      }
      if (bookingId) {
        const read = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params })
        expect(read.status()).toBe(200)
        const cancelled = await page.request.post(`/api/dashboard/bookings/${bookingId}/cancel`, { params, data: { version: (await read.json()).booking.version } })
        expect(cancelled.status(), await cancelled.text()).toBe(200)
        expect((await (await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params })).json()).booking.status).toBe('cancelled')
      }
    } finally { await release() }
  }
})


test('the five phone tabs open directly, recover from a missing page and share browser history', async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  const tenant = seededTenant('lodging')
  const restaurant = seededTenant('restaurant')
  await loginAs(page.request, baseURL!, undefined, restaurant.organizationId)
  await page.setViewportSize({ width: 375, height: 900 })
  await page.addLocatorHandler(page.getByTestId('notification-offer'), sheet => sheet.getByTestId('notification-dismiss').click())
  const root = `/dashboard/${tenant.slug}`
  const nav = page.getByTestId('dashboard-nav')
  await open(page, `/dashboard/${restaurant.slug}/calendar?view=month`)
  await expect(page.getByTestId('calendar-month-picker')).toBeVisible()
  await nav.getByRole('link', { name: 'Menu', exact: true }).click()
  await page.getByTestId('catalog-workspaces').click()
  await page.getByTestId(`catalog-${tenant.organizationId}`).click()
  await expect(page).toHaveURL(root)
  await nav.getByRole('link', { name: 'Calendar', exact: true }).click()
  await expect(page).toHaveURL(root + '/calendar?view=homes')
  await expect(page.getByTestId('all-homes-grid')).toBeVisible()
  await page.screenshot({ path: info.outputPath('calendar-lodging-after-workspace-switch.png') })
  expect((await page.goto(root + '/calendar?view=month'))?.status()).toBe(404)
  await expect(page.getByTestId('dashboard-not-found').getByRole('heading')).toHaveText('Page not found')

  const path = `${root}/bookings/00000000-0000-0000-0000-000000000000`
  expect((await page.goto(path))?.status()).toBe(404)
  const tabs = page.getByTestId('dashboard-nav').locator('a.dn-tab')
  await expect(tabs).toHaveCount(5)
  const destinations = await tabs.evaluateAll(links => links.map(link => ({ to: (link as HTMLAnchorElement).href, label: link.getAttribute('aria-label')! })))
  await page.screenshot({ path: info.outputPath('dashboard-not-found-tabs-375.png') })
  for (const destination of destinations) {
    await page.getByTestId('dashboard-nav').getByRole('link', { name: destination.label, exact: true }).click()
    await expect(page).toHaveURL(destination.to)
    await expect(page.getByTestId('dashboard-not-found')).toHaveCount(0)
    expect((await page.goto(path))?.status()).toBe(404)
    await expect(page.getByTestId('dashboard-not-found')).toBeVisible()
  }

  const screens = [
    ['', '', page.getByTestId('today-range-upcoming')],
    ['/products', '', page.getByRole('heading', { name: 'Your listings', exact: true })],
    ['/messages', '', page.getByRole('heading', { name: 'Messages', exact: true })],
    ['/menu', '', page.getByRole('heading', { name: 'Menu', exact: true })],
    ['/calendar', '?view=homes', page.getByTestId('all-homes-grid')],
  ] as const
  for (const [suffix, query, screen] of screens) {
    await open(page, root + suffix)
    await expect(page).toHaveURL(root + suffix)
    await expect(tabs.and(page.locator(`[href="${root + suffix + query}"]`))).toHaveAttribute('aria-current', 'page')
    await expect(screen).toBeVisible()
    if (suffix === '/calendar') await expect(page).toHaveTitle(`Calendar · ${tenant.name}`)
  }

  const timeOrigin = await page.evaluate(() => performance.timeOrigin)
  for (const [suffix, query, screen] of screens) {
    const to = root + suffix + query
    const tab = tabs.and(page.locator(`[href="${to}"]`))
    await tab.click()
    await expect(page).toHaveURL(to)
    await expect(tab).toHaveAttribute('aria-current', 'page')
    await expect(screen).toBeVisible()
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin)
  }
  await page.goBack()
  await expect(page).toHaveURL(root + '/menu')
  await expect(page.getByRole('heading', { name: 'Menu', exact: true })).toBeVisible()
  await expect(page).toHaveTitle(`Menu · ${tenant.name}`)
  await page.goForward()
  await expect(page).toHaveURL(root + '/calendar?view=homes')
  await expect(page.getByTestId('all-homes-grid')).toBeVisible()
  await expect(page).toHaveTitle(`Calendar · ${tenant.name}`)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin)
})
