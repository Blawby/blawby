import { expect, test, type BrowserContext } from '@playwright/test'
import { loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { seed } from './seed/manifest'
import { testBaseUrl } from './test-env'

type Navigation = { header: Array<{ label: string; target: { path: string } }> } | null

test('Blawby’s header shows its links only while they fit beside the account actions; otherwise the menu carries them', async ({ page, browser, baseURL }, testInfo) => {
  const organizationId = seed().platformOrganizationId
  await loginAs(page.request, baseURL!, undefined, organizationId)
  const release = await acquireTenantMutationLock(testInfo, organizationId)
  const call = async <T>(toolName: string, args: Record<string, unknown> = {}) => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: organizationId, ...args } })
    expect(response.status()).toBe(200)
    return mcpData<T>(await response.json())
  }
  const settings = async () => (await call<{ settings: { navigation: Navigation; navigation_revision: string } }>('get_organization_settings')).settings
  // A published language needs every header label in its Brand translation before the header may carry it.
  const translation = async (locale: string): Promise<Record<string, unknown>> => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_resource_localization', args: { organization_id: organizationId, resource_type: 'organization', resource_id: organizationId, locale } })
    expect(response.status()).toBe(200)
    const body = await response.json()
    if (body.result?.isError && JSON.stringify(body.result.content).includes('LOCALIZATION_NOT_FOUND')) return {}
    return mcpData<{ localization: { values: Record<string, unknown> } }>(body).localization.values
  }
  const store = async (navigation: Navigation) => {
    const labels = navigation?.header.map(item => item.label) ?? []
    const { locales } = await call<{ locales: Array<{ locale: string; is_source: boolean; status: string }> }>('list_organization_locales')
    for (const { locale } of locales.filter(row => !row.is_source && row.status === 'published')) {
      const values = await translation(locale)
      const translated = { ...(values.navigation as Record<string, string> | undefined), ...Object.fromEntries(labels.map(label => [label, label])) }
      await call('put_resource_localization', { resource_type: 'organization', resource_id: organizationId, locale, values: { ...values, navigation: translated } })
    }
    const { navigation_revision } = await settings()
    await call('update_organization_settings', { navigation, expected_navigation_revision: navigation_revision })
  }
  const links = (labels: string[]) => ({ header: labels.map(label => ({ label, target: { path: '/pricing' } })) })
  const short = ['Pricing', 'Products', 'Plugin']
  // The length of the German header, which needs more room than a 1100px row has.
  const long = ['Preise und Tarife', 'Funktionen im Überblick', 'Unterkünfte', 'Erlebnisse', 'Restaurants', 'Rechtsberatung', 'Dokumentation', 'Unternehmensblog']
  let original: { navigation: Navigation } | null = null
  let visitor: BrowserContext | null = null
  let unscripted: BrowserContext | null = null
  // A link or button drawn past the row's right edge: the header clips it, so the page itself never overflows.
  const beyondViewport = () => `(() => [...document.querySelectorAll('header a, header button')]
    .filter(element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible' && element.getBoundingClientRect().right > window.innerWidth)
    .map(element => element.textContent.trim()))()`
  try {
    original = { navigation: (await settings()).navigation }
    visitor = await browser.newContext({ viewport: { width: 1100, height: 800 } })
    const view = await visitor.newPage()
    const main = view.getByRole('navigation', { name: 'Main', exact: true })
    const menu = view.getByRole('button', { name: 'Open menu', exact: true })
    const horizontalOverflow = () => view.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    // The page as the server draws it, before any script measures the row: the links are laid out unseen, so none is drawn cut off.
    unscripted = await browser.newContext({ viewport: { width: 1100, height: 800 }, javaScriptEnabled: false })
    const firstPaint = await unscripted.newPage()

    await store(links(short))
    expect((await view.goto(testBaseUrl() + '/'))?.status()).toBe(200)
    for (const label of short) await expect(main.getByRole('link', { name: label, exact: true })).toBeVisible()
    await expect(menu).toBeHidden()
    expect(await horizontalOverflow()).toBe(0)
    expect(await view.evaluate(beyondViewport())).toEqual([])
    await view.screenshot({ path: testInfo.outputPath('platform-header-fits-1100.png') })

    await page.setViewportSize({ width: 1100, height: 800 })
    await page.route('**/api/auth/get-session**', route => route.abort())
    await page.addInitScript(() => {
      const firstHydratedFrame = new Promise<{ account: boolean; links: boolean; menu: boolean }>(resolve => {
        const observe = () => {
          const root = document.querySelector('#__nuxt') as (Element & { __vue_app__?: { $nuxt?: { isHydrating: boolean } } }) | null
          if (root?.__vue_app__?.$nuxt?.isHydrating !== false) {
            requestAnimationFrame(observe)
            return
          }
          const visible = (selector: string) => document.querySelector(selector)?.checkVisibility({ visibilityProperty: true }) ?? false
          resolve({ account: visible('header details > summary[aria-label]'), links: visible('header nav[aria-label="Main"]'), menu: visible('header button[aria-controls="platform-mobile-nav"]') })
        }
        requestAnimationFrame(observe)
      })
      Object.assign(window, { firstHydratedFrame })
    })
    expect((await page.goto(testBaseUrl() + '/'))?.status()).toBe(200)
    expect(await page.evaluate(() => (window as Window & { firstHydratedFrame: Promise<unknown> }).firstHydratedFrame))
      .toEqual({ account: true, links: true, menu: false })
    await page.screenshot({ path: testInfo.outputPath('platform-header-signed-in-1100.png') })

    await store(links(long))
    expect((await firstPaint.goto(testBaseUrl() + '/'))?.status()).toBe(200)
    await expect(firstPaint.getByRole('navigation', { name: 'Main', exact: true })).toBeHidden()
    await expect(firstPaint.getByRole('button', { name: 'Open menu', exact: true })).toBeVisible()
    expect(await firstPaint.evaluate(beyondViewport())).toEqual([])
    await firstPaint.screenshot({ path: testInfo.outputPath('platform-header-first-paint-1100.png') })
    expect((await view.goto(testBaseUrl() + '/'))?.status()).toBe(200)
    await expect(menu).toBeVisible()
    await expect(main).toBeHidden()
    expect(await horizontalOverflow()).toBe(0)
    expect(await view.evaluate(beyondViewport())).toEqual([])
    await view.screenshot({ path: testInfo.outputPath('platform-header-collapsed-1100.png') })
    await menu.click()
    const collapsed = view.locator('#platform-mobile-nav')
    for (const label of long) await expect(collapsed.getByRole('link', { name: label, exact: true })).toBeVisible()
    await view.screenshot({ path: testInfo.outputPath('platform-header-menu-1100.png') })
  } finally {
    try {
      await visitor?.close()
      await unscripted?.close()
      if (original) await store(original.navigation)
    } finally { await release() }
  }
})
