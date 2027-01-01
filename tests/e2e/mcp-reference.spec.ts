import { expect, test } from '@playwright/test'
import { MCP_TOOL_REFERENCE_PATH } from '../../shared/public-locale-routes'
import { testBaseUrl } from './test-env'

test('the full MCP reference is a single document without an app payload', async ({ page, request }) => {
  const origin = testBaseUrl()
  await page.setViewportSize({ width: 390, height: 844 })
  const response = await page.goto(origin + MCP_TOOL_REFERENCE_PATH)
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('heading', { level: 1, name: 'MCP tool reference' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What an assistant can change', exact: true })).toBeVisible()
  await expect(page.getByText(/trigger a charge on the saved card/).first()).toBeVisible()
  await expect(page.locator('a[href="#record_stay_payment"]').first()).toBeVisible()
  await expect(page.locator('script[type="module"][src^="/_nuxt/"], script#__NUXT_DATA__')).toHaveCount(0)
  await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute('href', '/docs-md/mcp-tool-reference.md')

  const mirror = await request.get(origin + '/docs-md/mcp-tool-reference.md')
  expect(mirror.status()).toBe(200)
  const text = await mirror.text()
  expect(text).toContain('## What an assistant can change')
  expect(text).toContain('trigger a charge on the saved card')
  const tools = [...text.matchAll(/<a id="([a-z][a-z0-9_]*)"><\/a>/g)].map(match => match[1])
  expect(tools).toContain('list_organizations')
  expect(tools.length).toBeGreaterThan(100)
  const html = await response!.text()
  const htmlTools = [...html.matchAll(/<a id="([a-z][a-z0-9_]*)"><\/a>/g)].map(match => match[1])
  expect(htmlTools).toEqual(tools)
  expect(html).toContain('Description and constraints')

  const contents = page.locator('details').filter({ has: page.locator('summary').getByText('On this page', { exact: true }) })
  await contents.locator('summary').click()
  await expect(contents).toHaveAttribute('open', '')
  await page.locator('button[popovertarget="platform-mobile-nav"]').click()
  await expect(page.locator('#platform-mobile-nav:popover-open')).toBeVisible()

  await page.goto(origin + MCP_TOOL_REFERENCE_PATH + '#list_organizations')
  const reload = await page.reload()
  expect(reload?.status()).toBe(200)
  await expect(page.locator('#list_organizations')).toHaveCount(1)
  await expect(page).toHaveURL(/#list_organizations$/)
})
