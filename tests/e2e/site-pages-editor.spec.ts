import { expect, test } from '@playwright/test'
import { captureWholePage, openTenantPage } from './helpers'
import { loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { readFile } from 'node:fs/promises'
import { seed, seededTenant } from './seed/manifest'
import { seededSiteHeaders, seededSiteURL } from './test-env'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import type { LogoPresentation } from '../../shared/media-placement-contract'

test('the Pages screens add a page, a section and a record, and each is read back through MCP', async ({ page, browser, request, baseURL }, testInfo) => {
  test.setTimeout(120_000)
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
  const path = '/' + title.toLowerCase().replaceAll(' ', '-') + '-custom'
  let pageId = ''
  try {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`/dashboard/${tenant.slug}/website/pages/new`)
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeDisabled()
    await expect(page.getByText(/^Title\s*\*$/)).toBeVisible()
    await expect(page.getByText('Changing the path automatically creates a 301 redirect from the old URL.')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('website-new-page-375.png') })
    await page.getByLabel('Title', { exact: true }).fill(title)
    await page.getByLabel('URL path', { exact: true }).fill(path)
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page).toHaveURL(/\/website\/pages\/[0-9a-f-]{36}$/)
    pageId = new URL(page.url()).pathname.split('/').at(-1)!

    await page.getByRole('link', { name: 'Add a section', exact: true }).click()
    // Adding a section is a picker of cards, each a type's name and what it is for.
    await expect(page.getByRole('heading', { name: 'Add a section', level: 1 })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Video', exact: true })).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'Video with highlights', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('website-add-section-375.png') })
    await page.getByRole('link', { name: 'Video', exact: true }).click()
    const sectionForm = page.locator('#dashboard-panel-organization-page-section')
    const videoUrl = sectionForm.getByRole('textbox', { name: 'YouTube link', exact: true })
    await expect(videoUrl).toHaveValue('')
    await expect(sectionForm.getByRole('textbox', { name: 'Video title', exact: true })).toHaveValue('')
    await expect(sectionForm.getByText('This field is required', { exact: true })).toHaveCount(0)
    await expect(sectionForm.getByText('Check the value in this field.', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('menu-parity-add-section-375.png'), animations: 'disabled' })
    await videoUrl.focus()
    await videoUrl.blur()
    await expect(sectionForm.getByText('This field is required', { exact: true })).toHaveCount(0)

    await page.goto(`/dashboard/${tenant.slug}/website/pages/${pageId}`)
    await page.getByRole('link', { name: 'Add a section', exact: true }).click()
    await page.getByRole('link', { name: 'Questions & answers', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Questions & answers', level: 1 })).toBeVisible()
    await sectionForm.getByLabel('Title', { exact: true }).fill('E2E questions')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page).toHaveURL(/\/sections\/[0-9a-f-]{36}$/)
    const saved = mcpData<{ page: SavedPage & { path: string } }>(await call('get_site_page', { variant_id: pageId })).page
    expect(saved.path).toBe(path)
    const section = saved.blocks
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

    await page.getByRole('link', { name: 'Add a section', exact: true }).click()
    await page.getByRole('link', { name: 'Text', exact: true }).click()
    const newText = page.getByRole('textbox', { name: 'Text', exact: true })
    await expect(newText).toHaveAttribute('contenteditable', 'true')
    await expect(newText).toHaveCSS('font-family', 'Poppins')
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready
      const urls = performance.getEntriesByType('resource').map(entry => entry.name)
      return urls.filter(url => /\.(woff2?|ttf)(?:\?|$)/.test(url)).map(url => new URL(url).pathname)
    })
    console.log('Rich text font requests:', JSON.stringify(fonts))
    expect(fonts.some(url => url.startsWith('/_expo/static/fonts/'))).toBe(true)
    expect(fonts.filter(url => /poppins/i.test(url) && !url.startsWith('/_expo/static/fonts/'))).toEqual([])
    const introduction = 'Some practical information about your visit.'
    await newText.fill(introduction)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page).toHaveURL(/\/sections\/[0-9a-f-]{36}$/)
    const visitor = await browser.newPage({ viewport: { width: 375, height: 812 } })
    try {
      const response = await openTenantPage(visitor, new URL(path, seededSiteURL('legal')).href, seededSiteHeaders('legal'))
      expect(response?.status()).toBe(200)
      const publicText = visitor.getByRole('main').getByText(introduction, { exact: true })
      await publicText.scrollIntoViewIfNeeded()
      await expect(publicText).toBeVisible()
      await visitor.screenshot({ path: testInfo.outputPath('website-public-text-375.png') })
    } finally { await visitor.close() }
    await page.getByRole('button', { name: /^Remove/ }).click()
    await page.getByRole('dialog', { name: /^Remove/ }).getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/website/pages/${pageId}$`))
    expect(mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.blocks).toEqual([])
    const website = `/dashboard/${tenant.slug}/website`
    const editor = `${website}/pages/${pageId}`
    const api = `/api/editor/organizations/${tenant.organizationId}`
    const media = await page.request.get(`${api}/media?kind=image`)
    expect(media.status()).toBe(200)
    const assets = (await media.json()).media as Array<{ id: string; alt_text?: string; file_name?: string }>
    const [first, replacement] = assets
    expect(first).toBeDefined()
    expect(replacement).toBeDefined()
    const caption = 'The sunlit entrance to the office is at the end of the courtyard, past the garden and the blue gate.'
    const featureTitles = ['Easy access', 'Clear pricing', 'Flexible appointments', 'Direct contact']
    // The blocks an assistant adds, sent with the page's own in one update_site_page.
    const added: unknown[] = []
    const append = async (type: string, data: Record<string, unknown>, slot?: string) => {
      added.push({ type, data, ...(slot ? { media: [{ asset_id: first!.id, slot }] } : {}) })
    }
    await append('feature_grid', { title: 'What to expect', items: featureTitles.map(title => ({ title, icon: 'ScaleIcon' })) })
    await append('hero', { title: 'Welcome', cta_label: 'Explore', cta_url: '/about', secondary_label: 'Contact us', secondary_url: '/contact' }, 'media')
    await append('image', { caption }, 'media')
    await append('team_grid', { items: [{ first_name: 'Alex', last_name: 'Reed' }] }, 'items.0.image')
    const list = '1. First note\n2. Second note'
    const paragraph = 'Some practical information about your visit.'
    const originalText = `${list}\n\n${paragraph}`
    await append('markdown', { markdown: originalText, editor_mode: 'rich' })
    const read = mcpData<{ page: SavedPage & { id: string; updated_at: string; path: string; title: string; page_type: string; recipe: string | null; sort_order: number } }>(await call('get_site_page', { variant_id: pageId })).page
    mcpData(await call('update_site_page', { variant_id: read.id, updated_at: read.updated_at, path: read.path, title: read.title, page_type: read.page_type, recipe: read.recipe, sort_order: read.sort_order, blocks: [...read.blocks, ...added] }))
    const blocks = mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.blocks
    const sectionPath = (type: string) => `${editor}/sections/${blocks.find(block => block.type === type)!.id}`
    const shot = async (name: string) => { await page.screenshot({ path: testInfo.outputPath(`website-${name}-375.png`), animations: 'disabled' }) }

    await page.goto(sectionPath('feature_grid'))
    for (const label of featureTitles) await expect(page.getByRole('link', { name: label, exact: true })).toBeVisible()
    const add = page.getByRole('link', { name: 'Add an item', exact: true })
    await add.scrollIntoViewIfNeeded()
    await shot('features')
    await page.getByRole('link', { name: featureTitles[0], exact: true }).click()
    const icon = page.getByRole('combobox', { name: 'Icon', exact: true })
    await expect(icon).toHaveText('Scales')
    await icon.click()
    await expect(page.getByRole('option', { name: 'Scales', exact: true })).toHaveAttribute('aria-selected', 'true')
    await shot('feature-item')
    await page.getByRole('option', { name: 'Calendar', exact: true }).click()
    await page.getByRole('textbox', { name: 'Link label', exact: true }).fill('Learn more')
    await page.getByRole('textbox', { name: 'Link URL', exact: true }).fill('/contact')
    await page.getByRole('dialog', { name: featureTitles[0], exact: true }).getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(async () => {
      const page = mcpData<{ page: { blocks: Array<{ type: string; data: { items?: Array<{ icon?: string }> } }> } }>(await call('get_site_page', { variant_id: pageId })).page
      return page.blocks.find(block => block.type === 'feature_grid')?.data.items?.[0]?.icon
    }).toBe('CalendarIcon')
    await page.goto(`${sectionPath('feature_grid')}/items/0`)
    await page.reload()
    await expect(page.getByRole('combobox', { name: 'Icon', exact: true })).toHaveText('Calendar')
    await expect(page.getByRole('textbox', { name: 'Link URL', exact: true })).toHaveValue('/contact')
    await shot('feature-item-reloaded')

    const browse = page.getByRole('button', { name: 'Browse your media library', exact: true })
    const removePhoto = page.getByRole('button', { name: 'Remove photo', exact: true })
    await page.goto(sectionPath('hero'))
    await expect(browse).toBeEnabled()
    await expect(removePhoto).toBeVisible()
    // A business's hero is written as its page shows it: the headline and the line under it, then its picture and buttons; Blawby's own product image and its proportions are not offered.
    await expect(page.getByRole('textbox', { name: 'Headline', exact: true })).toHaveValue('Welcome')
    for (const platformOnly of ['Product image', 'Image proportions']) await expect(page.getByText(platformOnly, { exact: true })).toHaveCount(0)
    await browse.first().scrollIntoViewIfNeeded()
    await shot('hero-media')
    const subheading = page.getByRole('textbox', { name: 'Supporting line', exact: true })
    await subheading.fill('Plan your visit with our team.')
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
    const [heroSaved] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `${api}/pages/${pageId}`),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ])
    expect(heroSaved.status()).toBe(200)
    await expect(page).toHaveURL(sectionPath('hero'))
    await page.goto(sectionPath('hero'))
    await page.reload()
    await expect(subheading).toHaveValue('Plan your visit with our team.')
    await expect(page.getByRole('textbox', { name: 'Button URL', exact: true })).toHaveValue('/about')
    await expect(page.getByRole('textbox', { name: 'Second button URL', exact: true })).toHaveValue('/contact')
    const hero = mcpData<{ page: { blocks: Array<{ type: string; data: Record<string, unknown> }> } }>(await call('get_site_page', { variant_id: pageId })).page.blocks.find(block => block.type === 'hero')!
    expect(hero.data).toMatchObject({ subtitle: 'Plan your visit with our team.', cta_url: '/about', secondary_url: '/contact' })
    await shot('hero-links-reloaded')
    await page.goto(sectionPath('image'))
    const captionField = page.getByRole('textbox', { name: 'Caption', exact: true })
    await expect(captionField).toHaveValue(caption)
    expect(await captionField.evaluate(node => node.tagName)).toBe('TEXTAREA')
    await expect(removePhoto).toBeVisible()
    await expect(browse).toBeEnabled()
    await shot('image')
    await browse.click()
    await page.getByRole('button', { name: replacement!.alt_text || replacement!.file_name || replacement!.id, exact: true }).click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(async () => {
      const edited = mcpData<{ page: { blocks: Array<{ type: string; media: Array<{ asset_id: string }> }> } }>(await call('get_site_page', { variant_id: pageId }))
      return edited.page.blocks.find(block => block.type === 'image')!.media.map(item => item.asset_id)
    }).toEqual([replacement!.id])

    await page.goto(`${sectionPath('team_grid')}/items/0`)
    // The person's own photo, not the section's background picture.
    const personPhoto = page.getByRole('group', { name: 'Photo', exact: true })
    await expect(personPhoto.getByRole('button', { name: 'Remove photo', exact: true })).toBeVisible()
    await expect(personPhoto.getByRole('button', { name: 'Browse your media library', exact: true })).toBeEnabled()
    await personPhoto.scrollIntoViewIfNeeded()
    await shot('team-person')

    await page.goto(sectionPath('markdown'))
    for (const label of ['Image', 'Questions & answers', 'How-to', 'Newsletter signup']) {
      await expect(page.getByRole('toolbar').getByRole('button', { name: label, exact: true })).toBeEnabled()
    }
    await shot('text')
    const readBlocks = async () => mcpData<{ page: { blocks: Array<{ type: string; data: { markdown?: string } }> } }>(await call('get_site_page', { variant_id: pageId })).page.blocks
    const editText = () => page.getByRole('textbox', { name: 'Text', exact: true })
    const insertImage = () => page.getByRole('toolbar').getByRole('button', { name: 'Image', exact: true }).click()
    await editText().press('Control+Home')
    await editText().press('ArrowRight')
    await page.getByRole('textbox', { name: 'Title', exact: true }).focus()
    await insertImage()
    await expect(page).toHaveURL(url => url.pathname.endsWith('/sections/new') && url.searchParams.get('type') === 'image')
    expect(await readBlocks()).toHaveLength(blocks.length)
    await page.goto(sectionPath('markdown'))
    expect((await readBlocks()).filter(block => block.type === 'markdown').map(block => block.data.markdown)).toEqual([originalText])

    await editText().press('Control+Home')
    await editText().press('ArrowRight')
    await insertImage()
    // The new image's own picture, not the text section's background picture behind it.
    await page.getByRole('group', { name: 'Image', exact: true }).getByRole('button', { name: 'Browse your media library', exact: true }).click()
    await page.getByRole('button', { name: replacement!.alt_text || replacement!.file_name || replacement!.id, exact: true }).click()
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(async () => (await readBlocks()).slice(-3).map(block => block.data.markdown ?? block.type)).toEqual([list, 'image', paragraph])

    await page.goto(`${editor}?editMode=preview&previewViewport=desktop`)
    const frame = page.getByTestId('content-preview-frame')
    await expect(frame).toBeVisible()
    await expect(frame.contentFrame().getByRole('heading', { name: 'Welcome', exact: true })).toBeVisible()
    const share = page.getByRole('button', { name: 'Share', exact: true })
    await expect(share).toBeEnabled()
    const savedPage = await page.request.get(`${api}/pages/${pageId}`)
    expect(savedPage.status()).toBe(200)
    const { public_url: publicUrl } = await savedPage.json()
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await share.click()
    await expect(page.getByText('Link copied', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(publicUrl)
    await shot('page-preview')

    for (const [name, route] of [['page', editor], ['brand', `${website}/brand`]]) {
      await page.goto(`${route}?editMode=translations`)
      await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveText('Choose a language')
      await shot(`${name}-translations`)
      await page.getByRole('link', { name: 'Manage languages', exact: true }).click()
      await expect(page).toHaveURL(`${website}/preferences/localization`)
      await expect(page.getByRole('heading', { name: 'Languages', exact: true })).toBeVisible()
    }

    await page.goto(`${website}/pages/tasks`)
    const dismiss = page.getByRole('button', { name: 'Dismiss task', exact: true })
    await expect(page.getByRole('link', { name: /^Add photo: Home/ })).toBeVisible()
    await expect(dismiss).toHaveCount(0)
    await shot('page-tasks')
    await page.goto(`${editor}/photo`)
    await expect(browse).toBeEnabled()
    await shot('page-photo')
    await browse.click()
    await page.getByRole('button', { name: replacement!.alt_text || replacement!.file_name || replacement!.id, exact: true }).click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page).toHaveURL(editor)
    const readCover = async () => {
      const placement = await page.request.get(`${api}/media`, { params: { owner_type: 'content_document', owner_id: pageId, slot: 'cover' } })
      expect(placement.status()).toBe(200)
      return (await placement.json()).media.map((asset: { id: string }) => asset.id)
    }
    expect(await readCover()).toEqual([replacement!.id])
    await page.goto(`${editor}/photo`)
    await expect(removePhoto).toBeVisible()
    await shot('page-cover-saved')
    await removePhoto.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page).toHaveURL(editor)
    expect(await readCover()).toEqual([])
  } finally {
    if (pageId) await call('delete_site_page', { variant_id: pageId, updated_at: mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: pageId })).page.updated_at })
  }
})

test('Pages saves the product image a Blawby products hero shows, and the public page draws that picture', async ({ page, browser, baseURL }, testInfo) => {
  const organizationId = seed().platformOrganizationId
  await loginAs(page.request, baseURL!, undefined, organizationId)
  const call = async <T>(toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: organizationId, ...args } })
    expect(response.status()).toBe(200)
    return mcpData<T>(await response.json())
  }
  type HeroPage = { id: string; updated_at: string; path: string; title: string; page_type: string; recipe: string | null; sort_order: number; blocks: Array<{ id: string; type: string; data: Record<string, unknown>; media: Array<{ asset_id: string; slot: string }> }> }
  const read = async (variantId: string) => (await call<{ page: HeroPage }>('get_site_page', { variant_id: variantId })).page
  const api = `/api/editor/organizations/${organizationId}`
  const release = await acquireTenantMutationLock(testInfo, organizationId)
  let saved: { pageId: string; hero: HeroPage['blocks'][number] } | null = null
  try {
    const { pages } = await call<{ pages: Array<{ id: string; path: string }> }>('list_site_pages', { locale: 'en' })
    const pageId = pages.find(entry => entry.path === '/products')!.id
    const before = await read(pageId)
    expect(before.recipe).toBe('products')
    saved = { pageId, hero: before.blocks.find(block => block.type === 'hero')! }
    const organizations = await page.request.get('/api/auth/organization/list')
    expect(organizations.status()).toBe(200)
    const slug = ((await organizations.json()) as Array<{ id: string; slug: string }>).find(row => row.id === organizationId)!.slug
    const uploaded = await page.request.post(`${api}/media/upload`, { headers: { origin: new URL(baseURL!).origin }, multipart: { image: { name: 'products-hero.avif', mimeType: 'image/avif', buffer: await readFile('tests/e2e/seed/media/office.avif') } } })
    expect(uploaded.status(), await uploaded.text()).toBe(200)
    const asset = await uploaded.json() as { asset_id: string; public_url: string }
    const library = await page.request.get(`${api}/media?kind=image`)
    expect(library.status()).toBe(200)
    const picked = ((await library.json()).media as Array<{ id: string; alt_text?: string; file_name?: string }>).find(item => item.id === asset.asset_id)!

    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`/dashboard/${slug}/website/pages/${pageId}/sections/${saved.hero.id}`)
    const field = page.getByRole('group', { name: 'Product image', exact: true })
    await field.getByRole('button', { name: 'Browse your media library', exact: true }).click()
    await page.getByRole('button', { name: picked.alt_text || picked.file_name || picked.id, exact: true }).click()
    const [patched] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `${api}/pages/${pageId}`),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ])
    expect(patched.status(), await patched.text()).toBe(200)
    await page.reload()
    await expect(field.getByRole('button', { name: 'Remove photo', exact: true })).toBeVisible()
    await field.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('website-products-hero-picture-375.png'), animations: 'disabled' })

    // A visitor's page, not the save, shows which picture the hero draws.
    const anonymous = await browser.newContext({ viewport: { width: 375, height: 812 } })
    try {
      const visitor = await anonymous.newPage()
      expect((await visitor.goto(new URL('/products', baseURL!).toString()))?.status()).toBe(200)
      const featured = visitor.locator('.kc-product-scene__featured img')
      await expect(featured).toHaveAttribute('src', asset.public_url)
      await featured.scrollIntoViewIfNeeded()
      await visitor.screenshot({ path: testInfo.outputPath('website-products-hero-public-375.png'), animations: 'disabled' })
    } finally { await anonymous.close() }
  } finally {
    try {
      if (saved) {
        const { pageId, hero } = saved
        const current = await read(pageId)
        await call('update_site_page', { variant_id: current.id, updated_at: current.updated_at, path: current.path, title: current.title, page_type: current.page_type, recipe: current.recipe, sort_order: current.sort_order,
          blocks: current.blocks.map(block => block.id === hero.id ? { ...block, media: hero.media } : block) })
      }
    } finally { await release() }
  }
})

test('Redirects shows its empty state and lists the 301 made through its form', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
  await page.setViewportSize({ width: 375, height: 812 })
  const api = `/api/editor/organizations/${tenant.organizationId}/redirects`
  const fromPath = `/old-${crypto.randomUUID()}`
  const read = async () => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'list_redirects', args: { organization_id: tenant.organizationId } })
    expect(response.status()).toBe(200)
    return mcpData<{ redirects: Array<{ id: string; from_path: string; to_path: string; status_code: number }> }>(await response.json()).redirects
  }
  expect(await read()).toEqual([])
  const response = await page.goto(`/dashboard/${tenant.slug}/website/preferences/redirects`)
  expect(response?.status()).toBe(200)
  await expect(page.getByText('No redirects', { exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Type', exact: true })).toHaveText('301 Permanent')
  await expect(page.getByRole('button', { name: 'Add redirect', exact: true })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('website-redirects-empty-375.png') })
  try {
    await page.getByRole('textbox', { name: 'From', exact: true }).fill(fromPath)
    await page.getByRole('textbox', { name: 'To', exact: true }).fill('/pricing')
    const posted = page.waitForResponse(entry => entry.url().endsWith(api) && entry.request().method() === 'POST')
    await page.getByRole('button', { name: 'Add redirect', exact: true }).click()
    expect((await posted).status()).toBe(201)
    expect(await read()).toEqual([expect.objectContaining({ from_path: fromPath, to_path: '/pricing', status_code: 301 })])
    await expect(page.getByText(fromPath, { exact: true })).toBeVisible()
    await expect(page.getByText('This field is required', { exact: true })).toHaveCount(0)
    await page.getByText(fromPath, { exact: true }).scrollIntoViewIfNeeded()
    await captureWholePage(page, testInfo.outputPath('website-redirects-list-375.png'))
  } finally {
    const created = (await read()).find(entry => entry.from_path === fromPath)
    if (created) expect((await page.request.delete(`${api}/${created.id}`)).status()).toBe(200)
  }
  await page.reload()
  await expect(page.getByText('No redirects', { exact: true })).toBeVisible()
})

test('logo shape exposes its selected value and survives a reload', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(60_000)
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.setViewportSize({ width: 375, height: 812 })
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const settingsPath = `/api/dashboard/settings?org=${tenant.slug}`
  type LogoMedia = { slot: string; asset_id: string; presentation: LogoPresentation | null }
  const read = async () => {
    const response = await page.request.get(settingsPath)
    expect(response.status()).toBe(200)
    return (await response.json() as { settings: { media: LogoMedia[] } }).settings.media
  }
  const bindings = (media: LogoMedia[]) => ['logo', 'logo_dark'].map(slot => {
    const saved = media.find(item => item.slot === slot)
    return { slot, asset_id: saved?.asset_id ?? null, presentation: saved?.presentation ?? null }
  })
  let before: LogoMedia[] | undefined
  try {
    before = await read()
    const assets = await page.request.get(`/api/editor/organizations/${tenant.organizationId}/media?kind=image`)
    expect(assets.status()).toBe(200)
    const image = (await assets.json()).media[0] as { id: string; alt_text?: string; file_name?: string }
    expect(image).toBeDefined()
    const imageLabel = image.alt_text || image.file_name
    expect(imageLabel).toBeTruthy()
    const shape = before.find(item => item.slot === 'logo')?.presentation?.shape === 'square' ? 'circle' : 'square'
    const label = shape === 'square' ? 'Square' : 'Circle'
    await page.goto(`/dashboard/${tenant.slug}/website/brand/logo`)
    const logo = page.getByTestId('logo-logo')
    await logo.getByRole('button', { name: 'Browse your media library', exact: true }).click()
    await page.getByRole('button', { name: imageLabel!, exact: true }).click()
    await logo.getByRole('radio', { name: label, exact: true }).check()
    const focus = logo.getByRole('button', { name: 'Set the logo focus', exact: true })
    await focus.scrollIntoViewIfNeeded()
    const bounds = await focus.boundingBox()
    expect(bounds).not.toBeNull()
    await page.mouse.click(bounds!.x + bounds!.width / 4, bounds!.y + bounds!.height / 2)
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/dashboard/settings')
    await page.getByTestId('logo-save').click()
    expect((await saved).status()).toBe(200)
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await page.reload()
    await expect(logo.getByRole('radio', { name: label, exact: true })).toBeChecked()
    const stored = (await read()).find(item => item.slot === 'logo')
    expect(stored).toMatchObject({ asset_id: image.id, presentation: { shape, focus: { x: 0.25, y: 0.5 } } })
    await page.screenshot({ path: testInfo.outputPath('website-logo-shape-reloaded-375.png') })
    const keyboardFocus = logo.getByRole('button', { name: 'Set the logo focus', exact: true })
    await keyboardFocus.focus()
    await keyboardFocus.press('Enter')
    const keyboardSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/dashboard/settings')
    await page.getByTestId('logo-save').click()
    expect((await keyboardSaved).status()).toBe(200)
    await page.reload()
    expect((await read()).find(item => item.slot === 'logo')?.presentation?.focus).toEqual({ x: 0.5, y: 0.5 })
    await keyboardFocus.scrollIntoViewIfNeeded()
    const freshBounds = await keyboardFocus.boundingBox()
    expect(freshBounds).not.toBeNull()
    await page.mouse.click(freshBounds!.x + freshBounds!.width / 4, freshBounds!.y + freshBounds!.height / 2)
    await expect(page.getByTestId('logo-save')).toBeEnabled()
    await keyboardFocus.dispatchEvent('click', { detail: 0 })
    await expect(page.getByTestId('logo-save')).toBeDisabled()

  } finally {
    try {
      if (before) {
        const restored = await page.request.patch(settingsPath, { data: { media: bindings(before) } })
        expect(restored.status()).toBe(200)
        expect(bindings(await read())).toEqual(bindings(before))
      }
    } finally { await release() }
  }
})

test('an existing top-level blog category saves a new name and description, read back in the list, MCP and the public blog', async ({ page, playwright, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
  await page.setViewportSize({ width: 375, height: 812 })
  type Category = { id: string; name: string; slug: string; description: string | null; parent_id: string | null }
  const call = async (toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: tenant.organizationId, ...args } })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const read = async () => mcpData<{ categories: Category[] }>(await call('list_article_categories', { collection: 'blog' })).categories.find(entry => entry.slug === 'client-guides')!
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  try {
    const before = await read()
    expect(before).toMatchObject({ name: 'Client guides', parent_id: null })
    const name = `Client guides ${crypto.randomUUID().slice(0, 8)}`
    const description = 'Answers to the questions clients ask before a consultation.'
    const guest = await playwright.request.newContext({ baseURL: seededSiteURL('legal'), extraHTTPHeaders: seededSiteHeaders('legal') })
    try {
      const list = `/dashboard/${tenant.slug}/website/blog/categories`
      await page.goto(`${list}/${before.id}`)
      const save = page.getByRole('button', { name: 'Save', exact: true })
      await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(before.name)
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
      await page.getByRole('textbox', { name: 'Description', exact: true }).fill(description)
      await expect(save).toBeEnabled()
      await page.screenshot({ path: testInfo.outputPath('website-category-edit-375.png') })
      const patched = page.waitForResponse(entry => new URL(entry.url()).pathname === `/api/editor/organizations/${tenant.organizationId}/blog/categories/${before.id}` && entry.request().method() === 'PATCH')
      await save.click()
      expect((await patched).status()).toBe(200)
      await expect(page).toHaveURL(new RegExp(`${list}\\?collection=blog$`))
      await page.reload()
      await expect(page.getByText(name, { exact: true })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('website-category-list-375.png') })
      expect(await read()).toMatchObject({ id: before.id, slug: before.slug, parent_id: null, name, description })
      const published = await guest.get(`/blog/category/${before.slug}`)
      expect(published.status()).toBe(200)
      const html = await published.text()
      expect(html).toContain(`>${name}</h1>`)
      expect(html).toContain(description)
    } finally {
      try {
        mcpData(await call('update_article_category', { category_id: before.id, name: before.name, description: before.description }))
        expect(await read()).toMatchObject({ name: before.name, description: before.description, parent_id: null })
      } finally { await guest.dispose() }
    }
  } finally { await release() }
})
