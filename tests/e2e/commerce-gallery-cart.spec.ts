import { expect, test } from '@playwright/test'
import { openTenantPage, serverSchemaTypes, waitForNuxtHydration } from './helpers'
import { loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'
import { E2E_PASSWORD, findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { SeedClient } from './seed/client'
import { toolFor } from './seed/tenants/common'
import { seededSiteHeaders, seededSiteURL } from './test-env'

test.describe.configure({ mode: 'serial' })

test('physical product media, variant SEO and mobile cart quantities work through the storefront', async ({ page }) => {
  const tenant = seededTenant('experience')
  const product = tenant.products['ceramic-bowl']!
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 390, height: 844 })
  const response = await openTenantPage(page, `${seededSiteURL('experience')}/products/${product.slug}`, seededSiteHeaders('experience'))
  expect(response?.status()).toBe(200)
  // Crawlers that run no scripts read only the served HTML.
  expect(serverSchemaTypes(await response!.text())).toContain('ProductGroup')
  const schema = await page.locator('script[type="application/ld+json"]').allTextContents()
  const group = schema.flatMap(text => JSON.parse(text)['@graph']).find(node => node['@type'] === 'ProductGroup')
  expect(group.hasVariant.map((variant: { offers: { price: string } }) => Number(variant.offers.price))).toEqual([18000, 80000])
  expect(group.image).toHaveLength(2)
  expect(group.aggregateRating).toBeUndefined()
  const gallery = page.locator('[data-media-gallery]')
  await expect(gallery.getByText('1 / 2', { exact: true })).toBeVisible()
  await gallery.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(gallery.getByText('2 / 2', { exact: true })).toBeVisible()
  await gallery.getByRole('button', { name: 'Prev', exact: true }).click()
  await expect(gallery.getByText('1 / 2', { exact: true })).toBeVisible()
  await gallery.getByRole('button', { name: `Open media, ${product.name}` }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Close photos and videos', exact: true }).click()
  await gallery.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('button', { name: 'Large', exact: true }).click()
  await expect(gallery.getByText('1 / 2', { exact: true })).toBeVisible()
  await expect(gallery.locator('img').first()).toHaveAttribute('src', tenant.media.studio!.public_url)
  await expect(page).toHaveURL(/[?&]variant=/)
  const linkedVariant = page.url()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Large', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(page.url()).toBe(linkedVariant)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const photos = gallery.locator('img')
  const leadPhoto = await photos.nth(0).boundingBox()
  const nextPhoto = await photos.nth(1).boundingBox()
  expect(leadPhoto!.width).toBeGreaterThan(nextPhoto!.width * 1.9)
  expect(nextPhoto!.y).toBeGreaterThanOrEqual(leadPhoto!.y + leadPhoto!.height)
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('desktop-product.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: test.info().outputPath('mobile-product.png'), fullPage: true })
  const quantity = page.getByRole('spinbutton')
  await page.getByRole('button', { name: 'Increment', exact: true }).click()
  await expect(quantity).toHaveValue('2')
  await expect(quantity).not.toBeFocused()
  await page.getByRole('button', { name: 'Decrement', exact: true }).click()
  await expect(quantity).toHaveValue('1')
  await expect(quantity).not.toBeFocused()
  await page.getByRole('button', { name: 'Buy it now', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cart', exact: true })).toBeVisible()
  const cartQuantity = page.getByRole('spinbutton')
  await expect(cartQuantity).toHaveValue('1')
  await expect(page.locator('header').getByRole('link', { name: 'Cart (1)', exact: true })).toHaveText('1')
  await expect(page.locator('header a[aria-label="Cart (1)"] .iconify')).toBeVisible()
  await page.getByRole('button', { name: 'Increment', exact: true }).click()
  await expect(cartQuantity).toHaveValue('2')
  await expect(page.locator('header').getByRole('link', { name: 'Cart (2)', exact: true })).toHaveText('2')
  await expect(cartQuantity).not.toBeFocused()
  await expect(page.locator('aside')).toContainText('160,000.00')
  await page.reload()
  await expect(cartQuantity).toHaveValue('2')
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    const layout = await page.evaluate(() => {
      const field = document.querySelector('input[role="spinbutton"]')!
      const input = field.getBoundingClientRect()
      const style = getComputedStyle(field)
      const container = document.querySelector('.tenant-container.py-12')!.getBoundingClientRect()
      const aside = document.querySelector('aside')!.getBoundingClientRect()
      return { overflow: document.documentElement.scrollWidth - innerWidth, textWidth: input.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), left: aside.left - container.left, right: container.right - aside.right }
    })
    expect(layout.overflow).toBeLessThanOrEqual(1)
    expect(layout.textWidth).toBeGreaterThanOrEqual(32)
    if (width < 1024) {
      expect(Math.abs(layout.left - layout.right)).toBeLessThanOrEqual(1)
      const cartLink = await page.locator('header').getByRole('link', { name: 'Cart (2)', exact: true }).boundingBox()
      const menu = await page.getByLabel('Toggle navigation', { exact: true }).boundingBox()
      const booking = await page.locator('header').getByRole('link', { name: 'Book a class', exact: true }).boundingBox()
      expect(booking!.x + booking!.width).toBeLessThanOrEqual(cartLink!.x)
      expect(menu!.x - (cartLink!.x + cartLink!.width)).toBeGreaterThanOrEqual(0)
      expect(menu!.x - (cartLink!.x + cartLink!.width)).toBeLessThanOrEqual(12)
    }
  }
  await page.getByRole('button', { name: 'Decrement', exact: true }).click()
  await expect(cartQuantity).toHaveValue('1')
  await expect(cartQuantity).not.toBeFocused()
  await expect(page.getByRole('button', { name: 'Ship', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /Thailand Post/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'Shipping address' })).toBeVisible()
  await expect(page.locator('aside')).toContainText('80,120.00')
  await page.getByRole('button', { name: 'Free pickup at Ao Nang Studio', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Shipping address' })).toHaveCount(0)
  await page.getByLabel('Your name', { exact: true }).fill('Cart Preview Guest')
  await page.getByLabel('Email', { exact: true }).fill('cart-preview@playwright.example')
  await expect(page.getByRole('button', { name: 'Continue to payment', exact: true })).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: test.info().outputPath('mobile-cart.png') })
  await page.locator('header').screenshot({ path: test.info().outputPath('mobile-header.png') })
  expect(errors).toEqual([])
})

test('an owner enables dish pickup and the cart keeps the location and reviewed price', async ({ baseURL, browser, page, request }) => {
  const tenant = seededTenant('restaurant')
  const brooklyn = tenant.locations.brooklyn!
  const other = tenant.locations['west-village']!
  const special = tenant.products['brooklyn-special']!
  const base = seededSiteURL('restaurant')
  const headers = seededSiteHeaders('restaurant')
  const owner = await SeedClient.signedIn(base, findE2eAuthFixture('user-e2e-demo-owner').email, E2E_PASSWORD)
  const tool = toolFor(owner, tenant)
  const { product } = await tool<{ product: { variants: Array<{ id: string; name: string; prices: Array<{ id: string; unit_amount: number }> }> } }>('get_product', { product_id: special.id })
  const large = product.variants.find(variant => variant.name === 'Large')!
  const price = large.prices[0]!
  const changePrice = (unit_amount: number, active = true) => tool('update_product', {
    product_id: special.id, variants: [{ id: large.id, prices: [{ id: price.id, unit_amount, active }] }],
  })
  try {
    await openTenantPage(page, `${base}/locations/${brooklyn.slug}/menu`, headers)
    await page.locator(`main a[href="/locations/${brooklyn.slug}/menu/${special.slug}"]`).first().click()
    await page.reload()
    await waitForNuxtHydration(page)
    await expect(page.getByRole('button', { name: 'Add to cart', exact: true })).toHaveCount(0)
    const dashboard = await browser.newPage()
    try {
      await loginAs(dashboard.request, baseURL!, 'user-e2e-demo-owner')
      await dashboard.goto(`${baseURL}/dashboard/${tenant.slug}/products`)
      await dashboard.getByRole('link', { name: 'Local pickup', exact: true }).click()
      await expect(dashboard.getByRole('heading', { name: 'Local pickup' })).toBeVisible()
      const pickup = dashboard.getByRole('switch', { name: brooklyn.title, exact: true })
      await expect(pickup).not.toBeChecked()
      await pickup.click()
      await expect(pickup).toBeChecked()
      await expect(pickup).toBeEnabled()
    } finally {
      await dashboard.close()
    }
    await page.reload()
    await waitForNuxtHydration(page)
    await expect(page.getByRole('button', { name: 'Add to cart', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Large', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Large', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const quoteResponse = page.waitForResponse(response => response.url().endsWith('/api/public/orders/quote'))
    await page.getByRole('button', { name: 'Buy it now', exact: true }).click()
    const quoted = await quoteResponse
    expect(quoted.status()).toBe(200)
    // Tenant resolution is one statement. The catalog, prices and pickup use one batch.
    expect(Number(quoted.headers()['x-d1-round-trip-count'])).toBe(2)
    expect(Number(quoted.headers()['x-d1-single-count'])).toBe(1)
    expect(Number(quoted.headers()['x-d1-batch-count'])).toBe(1)
    expect(await quoted.json()).toMatchObject({
      delivery_method: 'pickup', location: { id: brooklyn.id }, currency: 'USD', subtotal: 3200, shipping_rates: [],
      lines: [{ product_variant_id: large.id, price_id: price.id, variant_title: 'Large', unit_amount: 3200, quantity: 1 }],
    })
    const unavailable = await request.post(`${base}/api/public/orders/quote`, {
      headers, data: { lines: [{ product_variant_id: large.id, quantity: 1 }], delivery: { method: 'pickup', location_id: other.id } },
    })
    expect(unavailable.status()).toBe(409)
    expect((await unavailable.json()).data.code).toBe('PICKUP_UNAVAILABLE')
    await page.reload()
    await expect(page.getByRole('button', { name: `Free pickup at ${brooklyn.title}` })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Ship', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Shipping address' })).toHaveCount(0)
    await expect(page.locator('aside').getByText('Large', { exact: true })).toBeVisible()
    await page.getByLabel('Your name', { exact: true }).fill('Pickup Guest')
    await page.getByLabel('Email', { exact: true }).fill('pickup-guest@playwright.example')
    await changePrice(3500)
    const staleCheckout = page.waitForResponse(response => response.url().endsWith('/api/public/orders'))
    await page.getByRole('button', { name: 'Continue to payment', exact: true }).click()
    const refused = await staleCheckout
    expect(refused.status()).toBe(409)
    expect((await refused.json()).data.code).toBe('ORDER_QUOTE_CHANGED')
    await expect(page.getByText('Your order has changed. Review the updated cart before continuing to payment.', { exact: true })).toBeVisible()
    await expect(page.locator('aside')).toContainText('35.00')
    await expect(page.getByLabel('Your name', { exact: true })).toHaveValue('Pickup Guest')
    await expect(page).toHaveURL(/\/cart$/)

    await tool('set_product_publication', { product_id: special.id, locations: [{ location_id: brooklyn.id, published: false }] })
    try {
      const staleLocation = page.waitForResponse(response => response.url().endsWith('/api/public/orders'))
      await page.getByRole('button', { name: 'Continue to payment', exact: true }).click()
      const rejected = await staleLocation
      expect(rejected.status()).toBe(409)
      expect((await rejected.json()).data.code).toBe('PICKUP_UNAVAILABLE')
      await expect(page.getByText('These items cannot be collected there', { exact: true })).toBeVisible()
      await expect(page).toHaveURL(/\/cart$/)
    } finally {
      await tool('set_product_publication', { product_id: special.id, locations: [{ location_id: brooklyn.id, published: true }] })
    }

    await page.context().addCookies([{ name: 'kc_analytics_consent', value: encodeURIComponent(JSON.stringify({ kc_analytics: true })), url: base }])
    const recoverCart = async () => {
      const response = await page.request.get(`${base}/api/public/products?recently_viewed=true&locale=en`, { headers })
      expect(response.status(), await response.text()).toBe(200)
      const { items } = await response.json() as { items: Array<{ id: string; cart_recovery: boolean }> }
      return items.some(item => item.id === special.id && item.cart_recovery)
    }
    expect(await recoverCart()).toBe(true)
    await changePrice(3500, false)
    expect(await recoverCart()).toBe(false)

    const pepperoni = tenant.products.pepperoni!
    await page.goto(`${base}/locations/${brooklyn.slug}/menu/${pepperoni.slug}`)
    await expect(page.getByRole('link', { name: 'Order Now', exact: true })).toHaveAttribute('href', 'https://example.com/ember-slice/pepperoni')
    await expect(page.getByRole('button', { name: 'Add to cart', exact: true })).toHaveCount(0)
  } finally {
    try {
      await changePrice(price.unit_amount)
    } finally {
      try {
        await tool('set_pickup', { location_id: brooklyn.id, pickup_enabled: false })
      } finally {
        await owner.dispose()
      }
    }
  }
})

test('recently viewed and cart cards stay private, tenant-scoped and consented with one D1 batch', async ({ page, context, browser }) => {
  const tenant = seededTenant('experience')
  const product = tenant.products['ceramic-bowl']!
  const base = seededSiteURL('experience')
  const headers = seededSiteHeaders('experience')
  const home = await openTenantPage(page, base + '/', headers)
  expect(home?.status()).toBe(200)
  // The home says who the business is in the served HTML, for crawlers that run no scripts.
  expect(serverSchemaTypes(await home!.text())).toEqual(expect.arrayContaining(['LocalBusiness', 'WebSite', 'WebPage']))
  await expect(page.locator('[data-recently-viewed]')).toHaveCount(0)
  await context.addCookies([{ name: 'kc_analytics_consent', value: encodeURIComponent(JSON.stringify({ kc_analytics: true })), url: base }])
  await page.goto(`${base}/products/${product.slug}`)
  await expect(page.getByRole('heading', { name: product.name, exact: true })).toBeVisible()
  await expect.poll(async () => (await context.cookies()).some(cookie => cookie.name === 'kc_visitor_id')).toBe(true)
  const wheel = tenant.products['wheel-class']!
  const recorded = page.waitForResponse(response => response.url().endsWith('/api/analytics/track')
    && response.request().method() === 'POST' && response.request().postDataJSON()?.event_type === 'pageview'
    && response.request().postDataJSON()?.page_path === `/experiences/${wheel.slug}`)
  await page.goto(`${base}/experiences/${wheel.slug}?location_id=${tenant.locations['ao-nang']!.id}`)
  expect((await recorded).status()).toBe(200)
  await expect(page.locator('[data-recently-viewed]').getByText(product.name, { exact: true })).toBeVisible()
  await expect(page.locator('[data-recently-viewed]').getByText(wheel.name, { exact: true })).toHaveCount(0)
  const returned = await page.goto(base + '/')
  expect(returned?.status()).toBe(200)
  // SSR has no visitor products, even when the request carries the cart/history cookies.
  expect(await returned!.text()).not.toContain(product.name)
  const row = page.locator('[data-recently-viewed]')
  await expect(row.getByText(product.name, { exact: true })).toBeVisible()
  const endpoint = base + '/api/public/products?recently_viewed=true&locale=en'
  const recent = await context.request.get(endpoint, { headers })
  expect(recent.status(), await recent.text()).toBe(200)
  expect(recent.headers()['cache-control']).toBe('private, no-store, max-age=0')
  expect(recent.headers()['set-cookie']).toBeUndefined()
  for (const [cookie, message] of [[`cart_${tenant.organizationId}=not-json`, 'Cart cookie is invalid'], ['kc_visitor_id=not-a-visitor', 'Visitor cookie is invalid']]) {
    const invalid = await context.request.get(endpoint, { headers: { ...headers, cookie: `kc_analytics_consent=${encodeURIComponent(JSON.stringify({ kc_analytics: true }))}; ${cookie}` } })
    expect(invalid.status(), await invalid.text()).toBe(400)
    expect(await invalid.text()).toContain(message)
  }
  expect((await recent.json()).items.map((item: { id: string }) => item.id)).toEqual([wheel.id, product.id])
  const cookies = (await context.cookies()).map(cookie => cookie.name).sort()
  const fresh = await browser.newContext()
  try {
    const empty = await fresh.request.get(endpoint, { headers })
    expect(empty.status(), await empty.text()).toBe(200)
    expect(await empty.json()).toEqual({ items: [] })
    expect(Number(recent.headers()['x-d1-round-trip-count'])).toBe(1)
    expect(Number(recent.headers()['x-d1-batch-count'])).toBe(1)
    expect(Number(recent.headers()['x-d1-single-count'])).toBe(0)
  } finally { await fresh.close() }
  const other = await context.request.get(endpoint, { headers: seededSiteHeaders('restaurant') })
  expect(other.status(), await other.text()).toBe(200)
  expect(await other.json()).toEqual({ items: [] })
  await page.goto(`${base}/products/${product.slug}`)
  await waitForNuxtHydration(page)
  await page.getByRole('button', { name: 'Large', exact: true }).click()
  await expect(page).toHaveURL(/[?&]variant=/)
  await page.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await page.goto(base + '/')
  await expect(row.locator('[data-carousel-item]')).toHaveCount(2)
  await expect(row.locator('[data-carousel-item]').first()).toHaveAttribute('href', '/cart')
  await expect(row).toContainText('80,000.00')
  await expect(row).toContainText('Checkout')
  await page.setViewportSize({ width: 1280, height: 1200 })
  await row.evaluate(element => window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - 100))
  await page.screenshot({ path: test.info().outputPath('recently-viewed-cart.png') })
  const cartPage = await page.goto(base + '/cart')
  expect(cartPage?.status()).toBe(200)
  const cartCookie = (await context.cookies()).find(cookie => cookie.name === `cart_${tenant.organizationId}`)!
  const variantId = (JSON.parse(decodeURIComponent(cartCookie.value)) as Array<{ product_variant_id: string }>)[0]!.product_variant_id
  expect(await cartPage!.text()).not.toContain(variantId)
  await expect(page.getByRole('spinbutton')).toHaveValue('1')
  await page.goto(base + '/')
  await context.addCookies([{ name: 'kc_analytics_consent', value: encodeURIComponent(JSON.stringify({ kc_analytics: false })), url: base }])
  await page.evaluate(() => document.dispatchEvent(new Event('zarazConsentChoicesUpdated')))
  await expect(row).toHaveCount(0)
  const declined = await context.request.get(endpoint, { headers })
  expect(declined.status(), await declined.text()).toBe(200)
  expect(await declined.json()).toEqual({ items: [] })
  // This read adds no identity, history or personalization cookie.
  expect((await context.cookies()).map(cookie => cookie.name).filter(name => !cookies.includes(name))).toEqual([`cart_${tenant.organizationId}`].filter(name => !cookies.includes(name)))
})

test('authored practice-area pages record their linked offering for recently viewed', async ({ page, context }, testInfo) => {
  const tenant = seededTenant('legal')
  const product = tenant.products['family-law']!
  const base = seededSiteURL('legal')
  const headers = seededSiteHeaders('legal')
  await openTenantPage(page, base + '/', headers)
  const consultation = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Talk to an attorney', exact: true }) })
  await expect(consultation.getByRole('link', { name: 'Request a consultation', exact: true })).toHaveAttribute('href', '/schedule')
  await context.addCookies([{ name: 'kc_analytics_consent', value: encodeURIComponent(JSON.stringify({ kc_analytics: true })), url: base }])
  const recorded = page.waitForResponse(response => response.url().endsWith('/api/analytics/track')
    && response.request().method() === 'POST' && response.request().postDataJSON()?.event_type === 'pageview'
    && response.request().postDataJSON()?.page_path === '/services/family')
  await page.goto(base + '/services/family')
  expect((await recorded).status()).toBe(200)
  await page.goto(base + '/')
  const row = page.locator('[data-recently-viewed]')
  await expect(row.getByText(product.name, { exact: true })).toBeVisible()
  await expect(row.locator('[data-carousel-item]').first()).toHaveAttribute('href', '/services/family')
  const response = await context.request.get(base + '/api/public/products?recently_viewed=true&locale=en', { headers })
  expect(response.status(), await response.text()).toBe(200)
  expect((await response.json()).items.map((item: { id: string }) => item.id)).toEqual([product.id])
  expect(Number(response.headers()['x-d1-round-trip-count'])).toBe(1)
  expect((await page.goto(base + '/services'))?.status()).toBe(200)
  const listing = page.locator('[data-carousel-item]').filter({ hasText: product.name })
  await expect(listing).toHaveText(/View practice area/i)
  await expect(page.getByText('Practice Areas', { exact: true }).first()).toBeVisible()
  await listing.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('legal-walk-practice-areas.png') })
})
