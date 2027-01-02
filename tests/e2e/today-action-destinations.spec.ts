import { readFile } from 'node:fs/promises'
import { expect, test, type Request } from '@playwright/test'
import { dismissPreviewToolbar, openTenantPage, saveDashboardFixesEvidence } from './helpers'
import { seededSiteHeaders, seededSiteURL } from './test-env'
import { seededTenant } from './seed/manifest'
import { loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { blogCreatePath } from '../../server/utils/dashboard-links'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen'
import { resolveDashboardRoute } from '../../shared/dashboard-route'

const orgSlug = 'ember-slice-demo'
let organizationId: string
let editor: string

test.beforeEach(async ({ page, baseURL }) => {
  organizationId = seededTenant('restaurant').organizationId
  editor = `/api/editor/organizations/${organizationId}`
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, 'user-e2e-demo-owner')
})

test('a draft whose first save lost its answer goes on as that article, and its captions are on its page', async ({ page, browser, baseURL }) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Authoring writes require local D1.')
  const title = `E2E Lost answer ${Date.now()}`
  const call = async <T>(toolName: string, args: Record<string, unknown>) => {
    const answer = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: organizationId, ...args } })
    expect(answer.status(), await answer.text()).toBe(200)
    return mcpData<T>(await answer.json())
  }
  const creates = (url: URL) => url.pathname === `${editor}/blog/posts`
  let articleId: string | undefined
  try {
    expect((await page.goto(blogCreatePath(orgSlug)))?.status()).toBe(200)
    // The article is made and the author never hears of it.
    await page.route(creates, async route => {
      articleId = (await (await route.fetch()).json() as { id: string }).id
      await route.abort()
    }, { times: 1 })
    const save = page.getByRole('button', { name: 'Save draft', exact: true })
    await page.getByRole('textbox', { name: 'Post title', exact: true }).fill(title)
    const body = page.getByRole('textbox', { name: 'Article body', exact: true })
    await body.fill('The first words.')
    await save.click()
    await expect(page.getByRole('alert')).toBeVisible()
    await body.fill('The words as they are now.')
    await save.click()
    await expect(page).toHaveURL(`/dashboard/${orgSlug}/website/blog/${articleId}`)
    type Article = { post: { updated_at: string; status: string; public_path: string; blocks: Array<{ data: Record<string, unknown> }> } }
    const { post: draft } = await call<Article>('get_blog_post', { post_id: articleId })
    expect(draft).toMatchObject({ status: 'draft', blocks: [{ data: { markdown: 'The words as they are now.' } }] })
    const list = await page.request.get(resolveDashboardRoute(`/dashboard/${orgSlug}/website/blog?collection=blog`)!.documentPath)
    expect(catalogScreenDocumentSchema.parse(await list.json()).rows.filter(row => row.label === title).map(row => row.id)).toEqual([articleId])
    // The first video is the page's header, a gallery's caption is for all its pictures, and a visitor reads both.
    const { categories } = await call<{ categories: Array<{ id: string; name: string }> }>('list_article_categories', { collection: 'blog' })
    const uploaded = await page.request.post(`${editor}/media/upload`, { headers: { origin: new URL(baseURL!).origin }, multipart: { image: { name: 'dining-room.avif', mimeType: 'image/avif', buffer: await readFile('tests/e2e/seed/media/dish.avif') } } })
    expect(uploaded.status(), await uploaded.text()).toBe(200)
    const { asset_id } = await uploaded.json() as { asset_id: string }
    const { post } = await call<Article>('update_blog_post', { post_id: articleId, updated_at: draft.updated_at, category_id: categories.find(category => category.name === 'Kitchen')!.id, blocks: [
      { type: 'video', data: { url: 'https://youtu.be/abc123DEF45', title: 'The kitchen', caption: 'Filmed before service.' } },
      { type: 'gallery', data: { caption: 'The dining room, set for the evening.' }, media: [{ asset_id, slot: 'gallery' }] },
    ] })
    await call('update_blog_post', { post_id: articleId, updated_at: post.updated_at, status: 'published' })
    const { post: published } = await call<Article>('get_blog_post', { post_id: articleId })
    const anonymous = await browser.newContext()
    try {
      const visitor = await anonymous.newPage()
      expect((await openTenantPage(visitor, new URL(published.public_path, seededSiteURL('restaurant')).toString(), seededSiteHeaders('restaurant')))?.status()).toBe(200)
      await expect(visitor.getByText('Filmed before service.', { exact: true })).toBeVisible()
      await expect(visitor.getByText('The dining room, set for the evening.', { exact: true })).toBeVisible()
    } finally { await anonymous.close() }
  } finally {
    if (articleId) expect((await page.request.delete(`${editor}/blog/${articleId}`)).status()).toBe(200)
  }
})

test('a new article saves its composed body as a draft, then publishes and retries publication without creating another article', async ({ page, browser, baseURL }, testInfo) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Authoring writes require local D1.')
  await page.setViewportSize({ width: 375, height: 844 })
  const title = `E2E Direct article ${Date.now()}`
  const body = 'The author wrote this complete article before choosing Publish.'
  let articleId: string | null = null
  const creates: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === `${editor}/blog/posts`) creates.push(new URL(request.url()).pathname)
  })
  const interceptPublish = (url: URL) => url.pathname.startsWith(`${editor}/blog/`) && url.pathname.endsWith('/publish')
  try {
    const categoriesRead = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'list_article_categories', args: { organization_id: organizationId, collection: 'blog' } })
    expect(categoriesRead.status(), await categoriesRead.text()).toBe(200)
    const kitchen = mcpData<{ categories: Array<{ id: string; name: string }> }>(await categoriesRead.json()).categories.filter(category => category.name === 'Kitchen')
    expect(kitchen, 'The demo has its existing Kitchen category').toHaveLength(1)
    expect((await page.goto(blogCreatePath(orgSlug)))?.status()).toBe(200)
    const save = page.getByRole('button', { name: 'Save draft', exact: true })
    const directPublish = page.getByRole('button', { name: 'Publish', exact: true })
    await expect(save).toBeDisabled()
    // Publishing starts from a saved draft, which needs its title.
    await directPublish.click()
    await expect(page.getByText('This field is required', { exact: true })).toBeVisible()
    expect(creates).toEqual([])
    // A photo block waiting for its picture is on the page and is not an article yet.
    await page.getByTestId('editor-insert').click()
    await page.getByTestId('add-a-block').getByRole('button', { name: 'Photo', exact: true }).click()
    await expect(page.getByTestId('article-block-0').getByRole('button', { name: 'Upload', exact: true })).toBeVisible()
    await expect(save).toBeDisabled()
    // Titled, it is refused at the photo and nothing is made of it.
    await page.getByRole('textbox', { name: 'Post title', exact: true }).fill(title)
    await save.click()
    await expect(page.getByTestId('article-block-0').getByTestId('article-block-problem')).toHaveText('Add a photo to this section or remove the section.')
    expect(creates).toEqual([])
    expect((await page.goto(blogCreatePath(orgSlug)))?.status()).toBe(200)
    const titleField = page.getByRole('textbox', { name: 'Post title', exact: true })
    const bodyField = page.getByRole('textbox', { name: 'Article body', exact: true })
    await titleField.fill(title)
    await expect(save).toBeEnabled()
    expect(creates).toEqual([])
    await bodyField.fill(body)
    await expect(titleField).toHaveValue(title)
    await expect(bodyField).toHaveText(body)
    expect(creates).toEqual([])
    const created = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/blog/posts` && response.request().method() === 'POST')
    await save.click()
    const createResponse = await created
    expect(createResponse.status(), await createResponse.text()).toBe(200)
    articleId = (await createResponse.json() as { id: string }).id
    await expect(page).toHaveURL(`/dashboard/${orgSlug}/website/blog/${articleId}`)
    const draftRead = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_blog_post', args: { organization_id: organizationId, post_id: articleId } })
    expect(draftRead.status()).toBe(200)
    expect(mcpData<{ post: { title: string; status: string; blocks: Array<{ type: string; data: { markdown: string } }> } }>(await draftRead.json()).post)
      .toMatchObject({ title, status: 'draft', blocks: [{ type: 'markdown', data: { markdown: body } }] })
    let refused = false
    await page.route(interceptPublish, async route => {
      if (!refused && route.request().method() === 'POST') {
        refused = true
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Article publication failed for retry verification' }) })
      } else await route.continue()
    })
    // Publish checks where the draft will be found, and waits for what it still needs.
    await directPublish.click()
    await expect(page).toHaveURL(`/dashboard/${orgSlug}/website/blog/${articleId}/publish`)
    const check = page.locator('#dashboard-panel-blog-article-publish')
    const publish = check.getByRole('button', { name: 'Publish', exact: true })
    await expect(check.getByText('Choose a category before publishing.', { exact: true })).toBeVisible()
    await expect(publish).toBeDisabled()
    await expect(check.getByTestId('catalog-setting-slug')).not.toHaveText('URL slug')
    await saveDashboardFixesEvidence(page, testInfo, 'article-editor-publish-375.png', true)
    await check.getByTestId('catalog-setting-category').click()
    const category = page.getByRole('combobox', { name: 'Category', exact: true })
    await expect(page.getByRole('link', { name: 'Manage categories', exact: true })).toHaveAttribute('href', new RegExp(`/dashboard/${orgSlug}/website/blog/categories\\?collection=blog$`))
    await category.click()
    await page.getByRole('option', { name: 'Kitchen', exact: true }).click()
    await expect(category).toHaveText('Kitchen')
    await page.locator('#dashboard-panel-blog-article-category').getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page).toHaveURL(`/dashboard/${orgSlug}/website/blog/${articleId}/publish`)
    await expect(check.getByTestId('catalog-setting-category')).toContainText('Kitchen')
    await expect(publish).toBeEnabled()
    await publish.click()
    await expect(page.getByRole('alert')).toHaveText('That didn’t save. Try again.')
    await expect(publish).toBeEnabled()
    const stillDraft = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_blog_post', args: { organization_id: organizationId, post_id: articleId } })
    expect(mcpData<{ post: { status: string } }>(await stillDraft.json()).post.status).toBe('draft')
    const published = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/blog/${articleId}/publish` && response.request().method() === 'POST')
    await publish.click()
    const publishResponse = await published
    expect(publishResponse.status(), await publishResponse.text()).toBe(200)
    await expect(page).toHaveURL(`/dashboard/${orgSlug}/website/blog/${articleId}`)
    await expect(directPublish).toHaveCount(0)
    expect(creates).toEqual([`${editor}/blog/posts`])
    const read = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_blog_post', args: { organization_id: organizationId, post_id: articleId } })
    expect(read.status()).toBe(200)
    const article = mcpData<{ post: { title: string; status: string; updated_at: string; public_path: string; category: { id: string; name: string }; blocks: Array<{ type: string; data: { markdown: string } }> } }>(await read.json()).post
    expect(article).toMatchObject({ title, status: 'published', category: { id: kitchen[0]!.id, name: kitchen[0]!.name }, blocks: [{ type: 'markdown', data: { markdown: body } }] })
    const listRead = await page.request.get(resolveDashboardRoute(`/dashboard/${orgSlug}/website/blog?collection=blog`)!.documentPath)
    expect(listRead.status(), await listRead.text()).toBe(200)
    expect(catalogScreenDocumentSchema.parse(await listRead.json()).rows.filter(row => row.label === title).map(row => row.id)).toEqual([articleId])
    // An anonymous visitor, with no owner session, reads the published article.
    const anonymous = await browser.newContext()
    try {
      const visitor = await anonymous.newPage()
      const response = await openTenantPage(visitor, new URL(article.public_path, seededSiteURL('restaurant')).toString(), seededSiteHeaders('restaurant'))
      expect(response?.status()).toBe(200)
      await expect(visitor.getByRole('heading', { name: title, level: 1, exact: true })).toBeVisible()
      await expect(visitor.locator('main')).toContainText(body)
      await expect(visitor.getByText(body, { exact: true })).toBeVisible()
      await visitor.setViewportSize({ width: 375, height: 812 })
      await visitor.getByText(body, { exact: true }).scrollIntoViewIfNeeded()
      await visitor.screenshot({ path: testInfo.outputPath('website-published-article-375.png') })
      // Its translated page follows the order its sections are moved into.
      const call = async <T>(toolName: string, args: Record<string, unknown>) => {
        const answer = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: organizationId, ...args } })
        expect(answer.status(), await answer.text()).toBe(200)
        return mcpData<T>(await answer.json())
      }
      const text = (markdown: string) => ({ type: 'markdown', data: { markdown, editor_mode: 'rich' } })
      type Sections = { post: { blocks: Array<{ id: string; type: string; data: Record<string, unknown> }> } }
      const { post: { blocks: [first, second] } } = await call<Sections>('update_blog_post', { post_id: articleId, updated_at: article.updated_at, blocks: [text(body), text('A second section.')] })
      await call('put_resource_localization', { resource_type: 'content_document', resource_id: articleId, locale: 'th', values: { title: 'บทความ' },
        blocks: [{ ...text('ส่วนแรก'), source_block_id: first!.id }, { ...text('ส่วนที่สอง'), source_block_id: second!.id }] })
      const translated = new URL(`/th${article.public_path}`, seededSiteURL('restaurant')).toString()
      await openTenantPage(visitor, translated, seededSiteHeaders('restaurant'))
      await expect(visitor.locator('main')).toContainText(/ส่วนแรก[\s\S]*ส่วนที่สอง/)
      expect((await page.goto(`/dashboard/${orgSlug}/website/blog/${articleId}`))?.status()).toBe(200)
      await page.getByTestId('article-block-0').getByRole('textbox', { name: 'Article body', exact: true }).click()
      await page.keyboard.press('ControlOrMeta+Shift+ArrowDown')
      await expect(page.getByTestId('article-block-1').getByRole('textbox', { name: 'Article body', exact: true })).toHaveText(body)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.getByText('Saved', { exact: true })).toBeVisible()
      await openTenantPage(visitor, translated, seededSiteHeaders('restaurant'))
      await expect(visitor.locator('main')).toContainText(/ส่วนที่สอง[\s\S]*ส่วนแรก/)
    } finally { await anonymous.close() }

    const blog = `/dashboard/${orgSlug}/website/blog`
    const deletedArticle = articleId
    await page.getByTestId('editor-settings').click()
    await expect(page).toHaveURL(`${blog}/${deletedArticle}/settings`)
    await page.locator('#dashboard-panel-blog-article-settings').getByTestId('catalog-delete').click()
    const deletePath = `${editor}/blog/${deletedArticle}`
    const removed = page.waitForResponse(response => response.request().method() === 'DELETE' && new URL(response.url()).pathname === deletePath)
    let deleting = false
    const revisits: string[] = []
    const track = (request: Request) => {
      const url = new URL(request.url())
      if (request.method() === 'DELETE' && url.pathname === deletePath) deleting = true
      if (deleting && request.method() === 'GET' && url.pathname === '/api/dashboard/catalog' && url.searchParams.get('post_id') === deletedArticle) revisits.push(url.pathname)
    }
    page.on('request', track)
    try {
      await page.getByRole('dialog', { name: 'Delete article', exact: true }).getByTestId('catalog-confirm').click()
      expect((await removed).status()).toBe(200)
      articleId = null
      await expect(page).toHaveURL(blog)
      await expect(page.locator('#dashboard-panel-organization-blog')).toBeVisible()
      await expect(page.getByText(title, { exact: true })).toHaveCount(0)
      expect(revisits).toEqual([])
    } finally { page.off('request', track) }
    expect((await page.request.get(resolveDashboardRoute(`${blog}/${deletedArticle}`)!.documentPath)).status()).toBe(404)
  } finally {
    await page.unroute(interceptPublish)
    if (articleId) {
      const removed = await page.request.delete(`${editor}/blog/${articleId}`)
      expect(removed.status(), await removed.text()).toBe(200)
      expect((await page.request.get(resolveDashboardRoute(`/dashboard/${orgSlug}/website/blog/${articleId}`)!.documentPath)).status()).toBe(404)
    }
  }
})
