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
  const store = async (navigation: Navigation) => {
    const { navigation_revision } = await settings()
    await call('update_organization_settings', { navigation, expected_navigation_revision: navigation_revision })
  }
  const links = (labels: string[]) => ({ header: labels.map(label => ({ label, target: { path: '/pricing' } })) })
  const short = ['Pricing', 'Products', 'Plugin']
  // The length of the German header, which needs more room than a 1100px row has.
  const long = ['Preise und Tarife', 'Funktionen im Überblick', 'Unterkünfte', 'Erlebnisse', 'Restaurants', 'Rechtsberatung', 'Dokumentation', 'Unternehmensblog']
  let original: { navigation: Navigation } | null = null
  let visitor: BrowserContext | null = null
  try {
    original = { navigation: (await settings()).navigation }
    visitor = await browser.newContext({ viewport: { width: 1100, height: 800 } })
    const view = await visitor.newPage()
    const main = view.getByRole('navigation', { name: 'Main', exact: true })
    const menu = view.getByRole('button', { name: 'Open menu', exact: true })
    const horizontalOverflow = () => view.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

    await store(links(short))
    expect((await view.goto(testBaseUrl() + '/'))?.status()).toBe(200)
    for (const label of short) await expect(main.getByRole('link', { name: label, exact: true })).toBeVisible()
    await expect(menu).toBeHidden()
    expect(await horizontalOverflow()).toBe(0)
    await view.screenshot({ path: testInfo.outputPath('platform-header-fits-1100.png') })

    await store(links(long))
    expect((await view.goto(testBaseUrl() + '/'))?.status()).toBe(200)
    await expect(menu).toBeVisible()
    await expect(main).toBeHidden()
    expect(await horizontalOverflow()).toBe(0)
    await view.screenshot({ path: testInfo.outputPath('platform-header-collapsed-1100.png') })
    await menu.click()
    const collapsed = view.locator('#platform-mobile-nav')
    for (const label of long) await expect(collapsed.getByRole('link', { name: label, exact: true })).toBeVisible()
    await view.screenshot({ path: testInfo.outputPath('platform-header-menu-1100.png') })
  } finally {
    try {
      await visitor?.close()
      if (original) await store(original.navigation)
    } finally { await release() }
  }
})
