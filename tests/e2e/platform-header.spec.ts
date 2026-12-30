import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test'
import { waitForNuxtHydration } from './helpers'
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
  const store = async (navigation: Navigation, german?: string[]) => {
    const labels = navigation?.header.map(item => item.label) ?? []
    const { locales } = await call<{ locales: Array<{ locale: string; is_source: boolean; status: string }> }>('list_organization_locales')
    for (const { locale } of locales.filter(row => !row.is_source && row.status === 'published')) {
      const values = await translation(locale)
      const translated = { ...(values.navigation as Record<string, string> | undefined), ...Object.fromEntries(labels.map((label, index) => [label, locale === 'de' && german ? german[index]! : label])) }
      await call('put_resource_localization', { resource_type: 'organization', resource_id: organizationId, locale, values: { ...values, navigation: translated } })
    }
    const { navigation_revision } = await settings()
    await call('update_organization_settings', { navigation, expected_navigation_revision: navigation_revision })
  }
  const links = (labels: string[]) => ({ header: labels.map(label => ({ label, target: { path: label === 'Docs' ? '/docs' : '/pricing' } })) })
  const short = ['Pricing', 'Products', 'Docs']
  const english = ['Pricing', 'Features', 'Stays', 'Experiences', 'Restaurants', 'Legal', 'Docs', 'Blog']
  const german = ['Preise und Tarife', 'Funktionen im Überblick', 'Unterkünfte', 'Erlebnisse', 'Restaurants', 'Rechtsberatung', 'Dokumentation', 'Unternehmensblog']
  let original: { navigation: Navigation } | null = null
  let visitor: BrowserContext | null = null
  let unscripted: BrowserContext | null = null
  const desktopLinks = (view: Page) => view.locator('header nav[aria-label]').first()
  const toggle = (view: Page) => view.locator('header button[aria-controls="platform-mobile-nav"]')

  async function expectLayout(view: Page, labels: string[], fits: boolean) {
    const nav = desktopLinks(view)
    const menu = toggle(view)
    await expect(nav.getByRole('link', { includeHidden: true })).toHaveCount(labels.length)
    if (fits) {
      for (const label of labels) {
        await expect(nav.getByRole('link', { name: label, exact: true })).toBeInViewport({ ratio: 1 })
      }
      await expect(menu).not.toBeInViewport()
    } else {
      for (const link of await nav.locator('a').all()) await expect(link).not.toBeInViewport()
      await expect(menu).toBeInViewport({ ratio: 1 })
    }
    expect(await view.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  }

  async function checkFirstPaint(view: Page, url: string, labels: string[], fits: boolean) {
    let releaseScripts!: () => void
    const held = new Promise<void>(resolve => { releaseScripts = resolve })
    const holdScripts = async (route: Route) => {
      if (route.request().resourceType() === 'script') await held
      await route.continue()
    }
    await view.route('**/_nuxt/**', holdScripts)
    try {
      expect((await view.goto(url, { waitUntil: 'commit' }))?.status()).toBe(200)
      await expectLayout(view, labels, fits)
    } finally {
      releaseScripts()
      // Drain the held scripts before Playwright turns off interception.
      await view.unrouteAll({ behavior: 'wait' })
    }
    await view.waitForLoadState()
    await waitForNuxtHydration(view)
    await expectLayout(view, labels, fits)
    await expect(fits ? toggle(view) : desktopLinks(view)).toHaveAttribute('inert', '')
    await expect(fits ? desktopLinks(view) : toggle(view)).not.toHaveAttribute('inert', '')
  }

  try {
    original = { navigation: (await settings()).navigation }
    visitor = await browser.newContext()
    const view = await visitor.newPage()
    unscripted = await browser.newContext({ javaScriptEnabled: false })
    const firstPaint = await unscripted.newPage()

    const home = testBaseUrl() + '/'
    async function check(width: number, url: string, locale: string, labels: string[], fits: boolean) {
      const viewport = { width, height: 800 }
      await firstPaint.setViewportSize(viewport)
      expect((await firstPaint.goto(url))?.status()).toBe(200)
      await expect(firstPaint.locator('html')).toHaveAttribute('lang', locale)
      await expectLayout(firstPaint, labels, fits)
      await firstPaint.screenshot({ path: testInfo.outputPath(`platform-header-first-paint-${locale}-${width}.png`) })
      await expect(toggle(firstPaint)).toBeDisabled()
      await firstPaint.locator('header a[href$="/signup"]').focus()
      for (const label of labels) {
        await firstPaint.keyboard.press('Tab')
        const link = desktopLinks(firstPaint).getByRole('link', { name: label, exact: true })
        await expect(link).toBeFocused()
        await expect(link).toBeInViewport({ ratio: 1 })
      }
      await firstPaint.keyboard.press('Tab')
      await expect(toggle(firstPaint)).not.toBeFocused()
      await view.setViewportSize(viewport)
      await checkFirstPaint(view, url, labels, fits)
    }

    await store(links(english), german)
    await check(1440, home, 'en', english, true)
    await check(1100, home + 'de/', 'de', german, false)
    await toggle(view).click()
    const collapsed = view.locator('#platform-mobile-nav')
    for (const label of german) await expect(collapsed.getByRole('link', { name: label, exact: true })).toBeVisible()
    await view.screenshot({ path: testInfo.outputPath('platform-header-menu-1100.png') })

    await store(links(short))
    await check(1100, home, 'en', short, true)
    await desktopLinks(view).getByRole('link', { name: 'Docs', exact: true }).click()
    await expect(view).toHaveURL(home + 'docs')
    await expect(view.locator('header .kc-wordmark__suffix')).toHaveText('docs')
    await expect(toggle(view)).toBeInViewport({ ratio: 1 })
    await expect(toggle(view)).not.toHaveAttribute('inert', '')
    await toggle(view).focus()
    await expect(toggle(view)).toBeFocused()
    await view.keyboard.press('Enter')
    await expect(view.locator('#platform-mobile-nav')).toBeVisible()
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.context().route('**/api/auth/get-session**', route => route.abort())
    await checkFirstPaint(page, home, short, true)
    await expect(page.locator('header details > summary[aria-label]')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('platform-header-signed-in-1100.png') })
  } finally {
    try {
      await visitor?.close()
      await unscripted?.close()
      if (original) await store(original.navigation)
    } finally { await release() }
  }
})
