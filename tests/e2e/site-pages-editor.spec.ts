import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { seededTenant } from './seed/manifest'

test('the Pages screens add a page, a section and a record, and each is read back through MCP', async ({ page, request, baseURL }) => {
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
  await loginAs(request, baseURL!, 'user-e2e-ncls-owner')
  const tenant = seededTenant('legal')
  const title = `E2E page ${crypto.randomUUID().slice(0, 8)}`
  const call = async (toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: tenant.organizationId, ...args } })
    expect(response.status()).toBe(200)
    return response.json()
  }
  type SavedPage = { id: string; title: string; updated_at: string; blocks: Array<{ id: string; type: string; data: { title?: string; items?: Array<{ title: string; description?: string }> } }> }
  let pageId = ''
  try {
    await page.goto(`/dashboard/${tenant.slug}/website/pages/new`)
    await page.getByLabel('Title', { exact: true }).fill(title)
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page).toHaveURL(/\/website\/pages\/[0-9a-f-]{36}$/)
    pageId = new URL(page.url()).pathname.split('/').at(-1)!

    await page.getByRole('button', { name: 'Add a section', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Questions & answers', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Questions & answers', level: 1 })).toBeVisible()
    await page.locator('#dashboard-panel-organization-page-section').getByLabel('Title', { exact: true }).fill('E2E questions')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page).toHaveURL(/\/sections\/[0-9a-f-]{36}$/)
    const section = mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.blocks
    expect(section).toHaveLength(1)
    expect(section[0]).toMatchObject({ type: 'faq', data: { title: 'E2E questions' } })

    await page.getByRole('link', { name: /^Add an item/ }).click()
    await expect(page.getByLabel('Question', { exact: true })).toBeVisible()
    await page.getByLabel('Question', { exact: true }).fill('Do you offer evening consultations?')
    await page.getByLabel('Answer', { exact: true }).fill('Yes, by appointment.')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page).toHaveURL(/\/sections\/[0-9a-f-]{36}$/)
    const withItem = mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.blocks[0]!
    expect(withItem.data.items).toEqual([{ title: 'Do you offer evening consultations?', description: 'Yes, by appointment.' }])

    await page.getByRole('button', { name: /^Remove/ }).click()
    await page.getByRole('dialog', { name: /^Remove/ }).getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/website/pages/${pageId}$`))
    expect(mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.blocks).toEqual([])

    await page.getByRole('button', { name: 'Add a section', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Text', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'Text', exact: true })
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await expect(editor).toHaveCSS('font-family', 'Poppins')
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready
      const urls = performance.getEntriesByType('resource').map(entry => entry.name)
      return urls.filter(url => /\.(woff2?|ttf)(?:\?|$)/.test(url)).map(url => new URL(url).pathname)
    })
    console.log('Rich text font requests:', JSON.stringify(fonts))
    expect(fonts.some(url => url.startsWith('/_expo/static/fonts/'))).toBe(true)
    expect(fonts.filter(url => /poppins/i.test(url) && !url.startsWith('/_expo/static/fonts/'))).toEqual([])
  } finally {
    if (pageId) await call('delete_site_page', { variant_id: pageId, updated_at: mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.updated_at })
  }
})
