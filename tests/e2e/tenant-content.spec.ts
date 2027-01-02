import { readFile } from 'node:fs/promises'
import { expect, test, type Request } from '@playwright/test'
import { openTenantPage, saveDashboardFixesEvidence, serverSchemaTypes, waitForNuxtHydration } from './helpers'
import { loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { seededTenant } from './seed/manifest'
import { devLoginHeaders, seededSiteHeaders, seededSiteURL, testBaseUrl } from './test-env'
import { addLocalDays, localDateAt, localDateTimeToInstant } from '../../utils/timezone'
import { resolveDashboardLevels } from '../../shared/dashboard-route'

// Tenant behaviour that writes content or reads local-only routing. Real
// customer content is checked read-only against deployed sites in tests/deployed.

test('unknown sites render an unbranded 404 while resolved tenant errors retain their identity', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const unknown = await openTenantPage(page, `${testBaseUrl()}/`, { 'x-preview-tenant': 'no-such-organization' })
  expect(unknown?.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible()
  await expect(page.getByText('Error 404', { exact: true })).toBeVisible()
  const practice = seededTenant('legal')
  expect(await page.locator('body').innerText()).not.toMatch(new RegExp(`Krabi[Cc]law|${seededTenant('restaurant').name}|${practice.name}`))
  await page.unrouteAll()
  const missing = await openTenantPage(page, `${seededSiteURL('legal')}/no-such-page`, seededSiteHeaders('legal'))
  expect(missing?.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: practice.name, exact: true })).toBeVisible()
  // The error page links in the site's own language, which arrives with the error.
  await expect(page.locator('[data-public-consent] a')).toHaveAttribute('href', /\/policies\/privacy$/)
  const unsupported = await page.goto(`${seededSiteURL('legal')}/templates`)
  expect(unsupported?.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('a public site 500 shows only the generic error copy on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 844 })
  await page.emulateMedia({ colorScheme: 'light' })
  const url = seededSiteURL('legal')
  await page.route(url + '/', route => route.continue({ headers: {
    ...route.request().headers(), ...seededSiteHeaders('legal'), ...devLoginHeaders(), 'x-e2e-document-read-failure': '500',
  } }), { times: 1 })
  const response = await page.goto(url)
  expect(response?.status()).toBe(500)
  const privateServerText = /E2E document read refused|E2E private failure (reason|status|stack)/
  expect(await response!.text()).not.toMatch(privateServerText)
  await expect(page.getByRole('heading', { name: 'Something went wrong', exact: true })).toBeVisible()
  await expect(page.getByText('We hit an unexpected error. Please try again.', { exact: true })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(privateServerText)
  await saveDashboardFixesEvidence(page, testInfo, 'public-error-500.png')

  const normal = await openTenantPage(page, url, seededSiteHeaders('legal'))
  expect(normal?.status()).toBe(200)
  const privateClientText = /crypto\.randomUUID is not a function|E2E private client (data|stack)/
  expect(await normal!.text()).not.toMatch(privateClientText)
  await waitForNuxtHydration(page)
  await page.evaluate(async () => {
    const root = document.querySelector('#__nuxt') as (Element & {
      __vue_app__?: { $nuxt: { callHook(name: 'app:error', error: Error): Promise<void>; payload: { error: unknown } } }
    }) | null
    const nuxt = root?.__vue_app__?.$nuxt
    if (!nuxt) throw new Error('Nuxt did not mount the public page')
    // Follow the client error lifecycle: report the original exception, then let Nuxt draw its error payload.
    const error = Object.assign(new TypeError('crypto.randomUUID is not a function'), {
      data: { reason: 'E2E private client data' },
      stack: 'E2E private client stack',
    })
    await nuxt.callHook('app:error', error)
    nuxt.payload.error = error
  })
  await expect(page.getByRole('heading', { name: 'Something went wrong', exact: true })).toBeVisible()
  await expect(page.getByText('We hit an unexpected error. Please try again.', { exact: true })).toBeVisible()
  expect(await page.content()).not.toMatch(privateClientText)
  const clientPayload = await page.evaluate(() => {
    const root = document.querySelector('#__nuxt') as (Element & {
      __vue_app__?: { $nuxt: { payload: { error: Record<string, unknown> } } }
    }) | null
    return root?.__vue_app__?.$nuxt.payload.error
  })
  expect(clientPayload).toMatchObject({ status: 500 })
  expect(Object.keys(clientPayload!).filter(key => key !== 'tenantContext')).toEqual(['status'])
})

test('old public logo URLs redirect to the platform shield icons', async ({ request, baseURL }) => {
  for (const [asset, icon] of [
    ['logo', '512'],
    ['logo-192', '192'],
    ['maskable-192', 'maskable-192'],
    ['maskable-512', 'maskable-512'],
  ]) {
    const target = `/platform/blawby-${icon}.png`
    for (const prefix of ['krabi-claw', 'blawby']) {
      const legacy = await request.get(`/${prefix}-${asset}.png`, { maxRedirects: 0 })
      expect(legacy.status()).toBe(301)
      expect(new URL(legacy.headers().location!, baseURL).pathname).toBe(target)
    }
    const image = await request.get(target)
    expect(image.status()).toBe(200)
    expect(image.headers()['content-type']).toContain('image/png')
    expect((await image.body()).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  }
})

test('the platform publishes its localized homepage and includes its canonical URL in the sitemap', async ({ page, request, baseURL }) => {
  const translations = [
    ['ja', 'ウェブサイトを数分で公開'],
    ['zh-Hans', '几分钟内发布网站'],
    ['zh-Hant', '幾分鐘內發佈網站'],
  ] as const
  const sitemap = await request.get('/sitemap.xml')
  expect(sitemap.status()).toBe(200)
  const xml = await sitemap.text()
  for (const [locale, heading] of translations) {
    const response = await page.goto(`/${locale}/`)
    expect(response?.status()).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
    const canonical = new URL(`/${locale}`, baseURL).href
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical)
    await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute('href', new URL('/', baseURL).href)
    for (const [alternate] of translations) {
      await expect(page.locator(`link[rel="alternate"][hreflang="${alternate}"]`)).toHaveAttribute('href', new URL(`/${alternate}`, baseURL).href)
    }
    expect(xml).toContain(`<loc>${canonical}</loc>`)
    // A collection index is a published page in every language, so a visit to it is counted.
    const visit = await request.post('/api/analytics/track', {
      headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140 Safari/537.36' },
      data: { event_id: crypto.randomUUID(), event_type: 'pageview', page_path: `/${locale}/docs` },
    })
    expect(visit.status()).toBe(200)
  }
  expect(xml).not.toContain(`<loc>${new URL('/zz', baseURL).href}</loc>`)
  const unknown = await request.get('/zz/')
  expect(unknown.status()).toBe(404)
})

test('tenant blog search opens an article from its body and excludes another tenant', async ({ page, request }) => {
  const articleTitle = 'Preparing for your legal consultation'
  await openTenantPage(page, new URL('/blog', seededSiteURL('legal')).href, seededSiteHeaders('legal'))
  await waitForNuxtHydration(page)
  await expect(page.locator('link[rel=preconnect][href="https://media.blawby.com"]')).toHaveCount(1)
  await page.getByRole('button', { name: /search/i }).filter({ visible: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill('relevant documents')
  await dialog.getByRole('button', { name: new RegExp(articleTitle) }).click()
  await expect(page).toHaveURL(/\/blog\/preparing-for-your-legal-consultation/)
  await expect(page.getByRole('heading', { name: articleTitle, exact: true })).toBeVisible()

  const otherSite = await request.get('/api/public/search', {
    headers: seededSiteHeaders('restaurant'),
    params: { surface: 'tenant_blog', q: 'relevant documents' },
  })
  expect(otherSite.status(), await otherSite.text()).toBe(200)
  await expect(otherSite.json()).resolves.toMatchObject({ results: [] })
})

test('MCP publication makes a listed legal article without a cover public', async ({ request, playwright, browser, baseURL }, testInfo) => {
  await loginAs(request, baseURL!, 'user-e2e-ncls-owner')
  const tenant = seededTenant('legal')
  const call = async (toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(request, baseURL!, {
      method: 'tools/call', toolName, args: { ...args, organization_id: tenant.organizationId },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const { categories } = mcpData<{ categories: Array<{ id: string; name: string }> }>(await call('list_article_categories', { collection: 'blog' }))
  const category = categories.find(item => item.name === 'Client guides')
  expect(category).toBeDefined()
  const key = crypto.randomUUID()
  const title = `Documents for a legal consultation ${key}`
  const body = 'Bring copies of the letters you received from your school.'
  const transcript = 'Start with the letter the school sent you.'
  const draftArgs = {
    category_id: category!.id, title, idempotency_key: key, visibility: 'listed',
    blocks: [
      { type: 'markdown', data: { markdown: body, editor_mode: 'rich' } },
      { type: 'transcript', data: { markdown: transcript } },
    ],
  }
  const draft = await call('create_blog_post', draftArgs)
  const { post } = mcpData<{ post: { id: string; updated_at: string; public_path: string; preview_url: string; public_url: null; cover: null } }>(draft)
  expect(post.cover).toBeNull()
  expect(post.public_url).toBeNull()
  expect(draft.result.content[0].text).toContain(`[Preview article](<${post.preview_url}>)`)
  const signed = new URL(post.preview_url)
  const token = signed.searchParams.get('preview_token')!
  expect(/^[\w-]{43}$/.test(token)).toBe(true)
  const unsigned = new URL(post.public_path, signed)
  const openedAt = Date.now()
  for (const hours of [0, 12, 30 * 24]) {
    const reviewer = await browser.newPage()
    try {
      await reviewer.clock.setFixedTime(openedAt + hours * 60 * 60 * 1000)
      const response = await reviewer.goto(signed.href)
      expect(response?.status()).toBe(200)
      expect(response?.headers()['cache-control']).toContain('no-store')
      expect(response?.headers()['x-robots-tag']).toContain('noindex')
      expect(response?.headers()['referrer-policy']).toBe('no-referrer')
      await expect(reviewer.getByRole('heading', { name: title, exact: true })).toBeVisible()
      await expect(reviewer.getByText(body, { exact: true })).toBeVisible()
      expect((await reviewer.context().cookies()).find(cookie => cookie.name === 'kc_preview')?.expires).toBe(-1)
      expect((await reviewer.goto(unsigned.href))?.status()).toBe(200)
      await expect(reviewer.getByRole('heading', { name: title, exact: true })).toBeVisible()
      if (hours === 30 * 24) {
        await reviewer.screenshot({ path: testInfo.outputPath('signed-article-preview.png') })
      }
    } finally {
      await reviewer.close()
    }
  }
  const guest = await playwright.request.newContext({ baseURL: seededSiteURL('legal'), extraHTTPHeaders: seededSiteHeaders('legal') })
  try {
    const altered = `${token[0] === 'A' ? 'B' : 'A'}${token.slice(1)}`
    for (const [params, headers] of [
      [{ preview_token: altered }, seededSiteHeaders('legal')],
      [{ preview_token: token }, seededSiteHeaders('restaurant')],
    ] as const) {
      const denied = await guest.get(post.public_path, { params, headers })
      expect(denied.status()).toBe(404)
      expect(await denied.text()).not.toContain(body)
      expect(denied.headers()['set-cookie'] ?? '').not.toContain('kc_preview=')
    }
    const initialIndex = await guest.get('/blog')
    expect(initialIndex.status()).toBe(200)
    expect(await initialIndex.text()).not.toContain(post.public_path)

    const stale = await call('update_blog_post', { post_id: post.id, updated_at: '2000-01-01T00:00:00.000Z', status: 'published' })
    expect(stale.result.isError).toBe(true)
    expect(JSON.parse(stale.result.content[0].text)).toMatchObject({ status: 409 })
    expect((await guest.get(post.public_path)).status()).toBe(404)

    const tomorrow = addLocalDays(localDateAt(new Date(), tenant.timezone), 1)
    const scheduled = await request.patch(`/api/editor/organizations/${tenant.organizationId}/blog/${post.id}`, {
      data: { updated_at: post.updated_at, published_at: `${tomorrow}T09:00` },
    })
    expect(scheduled.status()).toBe(200)
    const { post: pending } = mcpData<{ post: { updated_at: string } }>(await call('get_blog_post', { post_id: post.id }))
    expect(pending).toMatchObject({ status: 'scheduled', published_at: localDateTimeToInstant(tomorrow, '09:00', tenant.timezone).toISOString() })
    const receipt = await call('update_blog_post', { post_id: post.id, updated_at: pending.updated_at, status: 'published' })
    const published = mcpData<{ changed: boolean; post: { public_url: string } }>(receipt)
    expect(published).toMatchObject({ changed: true, post: { id: post.id, status: 'published', published: true, visibility: 'listed' } })
    expect(new URL(published.post.public_url).pathname).toBe(post.public_path)
    expect(receipt.result.content[0].text).toContain(`[View article](<${published.post.public_url}>)`)
    const publicArticle = await guest.get(post.public_path)
    expect(publicArticle.status()).toBe(200)
    const articleHtml = await publicArticle.text()
    expect(articleHtml).toContain(`<p>${body}</p>`)
    // The transcript is in the server's HTML, inside a closed details element.
    expect(articleHtml).toMatch(new RegExp(`<details(?![^>]*\\sopen)[^>]*>\\s*<summary[^>]*>\\s*Read the transcript(?:(?!</details>)[\\s\\S])*<p>${transcript}</p>`))
    const publicIndex = await guest.get('/blog')
    expect(publicIndex.status()).toBe(200)
    expect(await publicIndex.text()).toContain(`href="${post.public_path}"`)
    const replay = await call('create_blog_post', draftArgs)
    expect(mcpData(replay)).toMatchObject({ post: { id: post.id, status: 'published' } })
    expect(replay.result.content[0].text).toContain(`[View article](<${published.post.public_url}>)`)
  } finally {
    await guest.dispose()
  }
})

test('MCP post publication keeps the website link when a social destination is disconnected', async ({ request, playwright, baseURL }) => {
  await loginAs(request, baseURL!, 'user-e2e-ncls-owner')
  const tenant = seededTenant('legal')
  const body = 'Our Raleigh office is taking legal consultation requests.'
  const draft = await mcpRequest(request, baseURL!, {
    method: 'tools/call', toolName: 'create_post',
    args: { organization_id: tenant.organizationId, idempotency_key: crypto.randomUUID(), body },
  })
  expect(draft.status()).toBe(200)
  const draftResult = await draft.json()
  const { post } = mcpData<{ post: { id: string; updated_at: string; preview_url: string } }>(draftResult)
  expect(draftResult.result.content[0].text).toContain(`[Preview post](<${post.preview_url}>)`)
  const preview = new URL(post.preview_url)
  const reviewer = await playwright.request.newContext({ baseURL: seededSiteURL('legal'), extraHTTPHeaders: seededSiteHeaders('legal') })
  try {
    expect((await reviewer.get(preview.pathname)).status()).toBe(404)
    const signedPost = await reviewer.get(preview.pathname + preview.search)
    expect(signedPost.status()).toBe(200)
    expect(await signedPost.text()).toContain(body)
  } finally {
    await reviewer.dispose()
  }

  const tomorrow = addLocalDays(localDateAt(new Date(), tenant.timezone), 1)
  const scheduled = await request.post(`/api/editor/organizations/${tenant.organizationId}/posts/${post.id}/publish`, {
    data: { updated_at: post.updated_at, published_at: `${tomorrow}T09:00`, schedule_channels: ['organization'],
      targets: [{ channel: 'organization' }, { channel: 'facebook', target_id: '1234', connection_revision: 'disconnected' }] },
  })
  expect(scheduled.status()).toBe(200)
  const { updated_at: scheduledRevision } = await scheduled.json()
  const pending = await mcpRequest(request, baseURL!, {
    method: 'tools/call', toolName: 'get_post', args: { organization_id: tenant.organizationId, post_id: post.id },
  })
  expect(pending.status()).toBe(200)
  expect(mcpData(await pending.json())).toMatchObject({ post: {
    status: 'draft', updated_at: scheduledRevision, publication_schedule: {
      status: 'scheduled', published_at: localDateTimeToInstant(tomorrow, '09:00', tenant.timezone).toISOString(), targets: [{ channel: 'organization' }],
    },
  } })

  const published = await mcpRequest(request, baseURL!, {
    method: 'tools/call', toolName: 'publish_post', args: {
      organization_id: tenant.organizationId, post_id: post.id, updated_at: scheduledRevision,
      targets: [{ channel: 'organization' }, { channel: 'facebook', target_id: '1234', connection_revision: 'disconnected' }],
    },
  })
  expect(published.status()).toBe(200)
  const { result } = await published.json()
  expect(result.isError).toBe(true)
  const receipt = JSON.parse(result.content[0].text)
  expect(receipt.outcomes).toMatchObject([
    { channel: 'organization', status: 'published', public_url: expect.any(String) },
    { channel: 'facebook', status: 'skipped', code: 'not_connected' },
  ])
  const url = receipt.outcomes[0].public_url
  expect(result.content[1].text).toContain(`[View on Website](<${url}>)`)
  expect(result.content[1].text).not.toContain('[View on Facebook]')
  const publicPost = await request.get(new URL(url).pathname, { headers: seededSiteHeaders('legal') })
  expect(publicPost.status()).toBe(200)
  expect(await publicPost.text()).toContain(body)
})

test('MCP site-page saves and product publication link to the guest page or the editor', async ({ page, playwright, baseURL }) => {
  const request = page.request
  await loginAs(request, baseURL!, 'user-e2e-ncls-owner')
  const tenant = seededTenant('legal')
  const call = async (toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(request, baseURL!, {
      method: 'tools/call', toolName, args: { organization_id: tenant.organizationId, ...args },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  type SavedPage = { id: string; page_id: string; blocks: Array<{ id: string }>; path: string; page_type: string; recipe: string | null; sort_order: number; updated_at: string; admin_edit_url: string; public_url: string | null }
  const suffix = crypto.randomUUID()
  const title = `Education consultation ${suffix}`
  const path = `/services/education-${suffix}`
  const paragraphs = (markdown: string) => [{ type: 'markdown', data: { markdown, editor_mode: 'rich' } }]
  const guest = await playwright.request.newContext({ baseURL: seededSiteURL('legal'), extraHTTPHeaders: seededSiteHeaders('legal') })
  try {
    const created = await call('create_site_page', {
      path: `/office-information-${suffix}.notes`, title: 'Office information',
      blocks: [
        ...paragraphs('The Raleigh office is open for consultations.'),
        ...Array.from({ length: 49 }, (_, index) => ({
          type: 'markdown', data: { markdown: `Office note ${index}: ${'"'.repeat(12_000)}`, editor_mode: 'source' },
        })),
      ],
    })
    const { page: officePage } = mcpData<{ page: SavedPage }>(created)
    expect(new URL(officePage.public_url!).pathname).toBe(officePage.path)
    expect(created.result.content[0].text).toContain(`[View page](<${officePage.public_url}>)`)
    const office = await guest.get(new URL(officePage.public_url!).pathname)
    expect(office.status()).toBe(200)
    const officeHtml = await office.text()
    expect(officeHtml).toContain('>The Raleigh office is open for consultations.</')
    expect(officeHtml).toContain('Office note 48:')
    const document = await guest.get('/api/public/pages', { params: { path: `${officePage.path}/` } })
    expect(document.status()).toBe(200)
    expect(document.headers()['x-d1-round-trip-count']).toBe('2')
    const { page: publicOffice } = await document.json()
    expect(publicOffice.id).toBe(officePage.id)
    expect(publicOffice.blocks).toHaveLength(50)
    for (const [index, block] of publicOffice.blocks.slice(1).entries()) {
      expect(block.data.markdown).toBe(`Office note ${index}: ${'"'.repeat(12_000)}`)
    }

    await call('add_organization_language', { locale: 'es' })
    const translation = await call('create_site_page', {
      page_id: officePage.page_id, locale: 'es', path: officePage.path,
      title: 'Información de la oficina', blocks: paragraphs('La oficina de Raleigh ofrece consultas.').map(block => ({ ...block, source_block_id: officePage.blocks[0]!.id })),
    })
    const { page: translatedPage } = mcpData<{ page: SavedPage }>(translation)
    expect(translatedPage.public_url).toBeNull()
    const translationEditor = new URL(translatedPage.admin_edit_url, baseURL).href
    expect(translation.result.content[0].text).toContain(`[Edit page](<${translationEditor}>)`)
    const translatedFields = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/api/dashboard/localization' && url.searchParams.get('resource_id') === officePage.page_id && url.searchParams.get('locale') === 'es'
    })
    const editor = await page.goto(translationEditor)
    expect(editor?.status()).toBe(200)
    expect(editor?.request().redirectedFrom()).toBeNull()
    const editorValues = await translatedFields
    expect(editorValues.status()).toBe(200)
    expect(editorValues.headers()['x-d1-batch-count']).toBe('1')
    expect(editorValues.headers()['x-d1-round-trip-count']).toBe('1')
    await expect(page.getByTestId('localize-field-title')).toHaveValue('Información de la oficina')
    await expect(page.getByTestId(`localize-field-content:${officePage.blocks[0]!.id}:markdown`)).toHaveValue('La oficina de Raleigh ofrece consultas.')
    await expect(page.getByTestId(`localize-field-content:${officePage.blocks[49]!.id}:markdown`)).toHaveValue('')
    expect((await guest.get(`/es${translatedPage.path}`)).status()).toBe(404)

    const { product } = mcpData<{ product: { id: string; page: { id: string } } }>(await call('create_product', {
      idempotency_key: suffix, kind: 'service', name: title, active: true,
      order_url: 'https://scheduler.example/harbor-legal-aid',
      variants: [{ name: 'Consultation', prices: [{ unit_amount: 0, currency: 'USD' }] }],
      page: { path, title, blocks: [] },
    }))
    const { page: draft } = mcpData<{ page: SavedPage }>(await call('get_site_page', { variant_id: product.page.id }))
    const save = { variant_id: draft.id, path, title, page_type: draft.page_type, recipe: draft.recipe, sort_order: draft.sort_order }
    const edited = await call('update_site_page', {
      ...save, updated_at: draft.updated_at, blocks: paragraphs('Bring the school notices to your consultation.'),
    })
    const { page: saved } = mcpData<{ page: SavedPage }>(edited)
    expect(saved.public_url).toBeNull()
    const pageEditor = new URL(saved.admin_edit_url, baseURL).href
    expect(edited.result.content[0].text).toContain(`[Edit page](<${pageEditor}>)`)
    expect((await request.get(pageEditor, { maxRedirects: 0 })).status()).toBe(200)
    expect((await guest.get(path)).status()).toBe(404)

    type Published = { public_url: string | null; admin_edit_url: string; publications: Array<{ published: boolean }> }
    const live = mcpData<{ product: Published }>(await call('set_product_publication', { product_id: product.id, published: true })).product
    expect(live.publications.map(entry => entry.published)).toEqual([true])
    expect(new URL(live.public_url!).pathname).toBe(path)
    const publicPage = await guest.get(new URL(live.public_url!).pathname)
    expect(publicPage.status()).toBe(200)
    expect(await publicPage.text()).toContain('>Bring the school notices to your consultation.</')

    const editedLive = await call('update_site_page', {
      ...save, updated_at: saved.updated_at, removed_block_ids: saved.blocks.map(block => block.id),
      blocks: paragraphs('Bring the school notices and evaluations to your consultation.'),
    })
    const { page: updated } = mcpData<{ page: SavedPage }>(editedLive)
    expect(updated.public_url).toBe(live.public_url)
    expect(editedLive.result.content[0].text).toContain(`[View page](<${live.public_url}>)`)
    const updatedPublicPage = await guest.get(new URL(updated.public_url!).pathname)
    expect(updatedPublicPage.status()).toBe(200)
    expect(await updatedPublicPage.text()).toContain('>Bring the school notices and evaluations to your consultation.</')

    const privateProduct = mcpData<{ product: Published }>(await call('set_product_publication', { product_id: product.id, published: false })).product
    expect(privateProduct).toMatchObject({ public_url: null, publications: [{ published: false }] })
    expect((await request.get(new URL(privateProduct.admin_edit_url, baseURL).href, { maxRedirects: 0 })).status()).toBe(200)
    expect((await guest.get(path)).status()).toBe(404)
  } finally {
    await guest.dispose()
  }
})

test('dashboard search opens the signed-in business’s record', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
  await page.goto(`/dashboard/${tenant.slug}/menu`)
  await page.getByTestId('dashboard-search').click()
  const dialog = page.getByRole('dialog', { name: 'Search' })
  await dialog.getByPlaceholder('Search…').fill('Preparing for your legal consultation')
  const result = dialog.getByText('Preparing for your legal consultation', { exact: true })
  await expect(result).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('menu-parity-dashboard-search-1280.png') })
  await result.click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/${tenant.slug}/website/blog/`))

  const otherSite = await page.request.get('/api/dashboard/search', {
    params: { org: seededTenant('restaurant').slug, q: 'seasonal dishes' },
  })
  expect(otherSite.status(), await otherSite.text()).toBe(404)

  // Log out asks in a dialog over the Menu, on screen where it was tapped; Cancel keeps the session and Log out ends it.
  await page.goto(`/dashboard/${tenant.slug}/menu`)
  await page.getByRole('button', { name: 'Log out', exact: true }).click()
  const asked = page.getByRole('dialog', { name: 'Log out', exact: true })
  await expect(asked.getByText('Are you sure you want to log out?', { exact: true })).toBeInViewport()
  await asked.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(asked).toHaveCount(0)
  await expect(page).toHaveURL(`/dashboard/${tenant.slug}/menu`)
  await page.getByRole('button', { name: 'Log out', exact: true }).click()

  // A refused sign-out leaves the Menu open and resumes the read that sign-out interrupted.
  const menu = (url: URL) => url.pathname === '/api/dashboard/menu' && url.searchParams.get('view') === 'screen'
  // The first request stalls at the route until the browser cancels it during sign-out.
  const intercepted = Promise.withResolvers<Request>()
  await page.route(menu, route => intercepted.resolve(route.request()), { times: 1 })
  await page.route('**/api/auth/sign-out', route => route.fulfill({ status: 500, json: { message: 'Sign-out diagnostic 500' } }), { times: 1 })
  const [pending] = await Promise.all([
    intercepted.promise,
    page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) }),
  ])
  const [resumed] = await Promise.all([
    page.waitForResponse(response => menu(new URL(response.url()))),
    page.waitForEvent('requestfailed', request => request === pending),
    asked.getByTestId('catalog-confirm').click(),
    expect(page.getByText('That didn’t save. Try again.', { exact: true })).toBeVisible(),
  ])
  expect(resumed.status()).toBe(200)
  await expect(page.getByTestId('app-failure')).toHaveCount(0)
  await expect(page).toHaveURL(`/dashboard/${tenant.slug}/menu`)

  await expect(asked).toHaveCount(0)
  await page.getByRole('button', { name: 'Log out', exact: true }).click()
  await asked.getByTestId('catalog-confirm').click()
  await expect(page).toHaveURL(/\/login(\?|$)/)
  expect((await page.request.get('/api/auth/get-session')).status()).toBe(200)
  expect(await (await page.request.get('/api/auth/get-session')).json()).toBeNull()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: testInfo.outputPath('website-dashboard-signed-out-375.png') })
})

test('Blawby Support uses Blawby’s domain setup guidance to answer a paraphrased question', async ({ page }) => {
  test.slow()
  await page.goto('/help')
  await waitForNuxtHydration(page)
  await page.getByPlaceholder('Ask Blawby Support…').fill('What DNS records do I need to point my domain at my site?')
  const response = page.waitForResponse(result => result.url().endsWith('/api/public/help/agent'))
  await page.getByRole('button', { name: 'Send message' }).click()
  const answer = await response
  expect(answer.status(), await answer.text()).toBe(200)
  const body = await answer.json()
  expect(body.citations).toEqual(expect.arrayContaining([expect.objectContaining({
    id: 'faq:custom-domain',
    snippet: expect.stringContaining('add the DNS records Blawby provides'),
  })]))
  expect(body.reply).toMatch(/DNS/i)
  await expect(page.locator('.prose').filter({ hasText: /DNS/i })).toBeVisible()
})

test('Blawby Support sends an escalated chat to the platform inbox', async ({ page, browser, baseURL }) => {
  test.slow()
  const message = 'I cannot access my account and would like to open a support case.'
  await page.goto('/help')
  await waitForNuxtHydration(page)
  await expect(page.getByRole('heading', { name: 'Blawby Support', exact: true })).toBeVisible()
  await expect(page.getByText(/Hi, I’m Blawby Support/)).toBeVisible()
  await page.getByPlaceholder('Ask Blawby Support…').fill(message)
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await page.getByRole('button', { name: 'Create support case', exact: true }).click()

  const form = page.getByRole('dialog', { name: 'Support case' })
  await expect(form.getByRole('textbox', { name: 'Topic' })).not.toHaveValue('')
  await expect(form.getByRole('textbox', { name: 'Message' })).toHaveValue(new RegExp(message.replace(/\./g, '\\.')))
  await form.getByRole('textbox', { name: 'Name' }).fill('Support Journey')
  await form.getByRole('textbox', { name: 'Email' }).fill('support-journey@playwright.example')
  await form.getByRole('checkbox', { name: /I consent/ }).check()

  const submission = page.waitForResponse(response => new URL(response.url()).pathname === '/api/public/help/contact' && response.request().method() === 'POST')
  await form.getByRole('button', { name: 'Send support request' }).click()
  const sent = await submission
  expect(sent.status(), await sent.text()).toBe(201)
  const { conversation_id } = await sent.json() as { conversation_id: string }
  await expect(page.getByText('Thanks. Your support request is on its way and the team will follow up by email.')).toBeVisible()

  const owner = await browser.newContext()
  try {
    await loginAs(owner.request, baseURL!)
    const inbox = await owner.newPage()
    expect((await inbox.goto(new URL(`/dashboard/platform/messages/${conversation_id}`, baseURL).href))?.status()).toBe(200)
    await expect(inbox.locator('#dashboard-panel-organization-messages-thread').getByText(message)).toBeVisible()
    // The owner answers in the thread; the transcript read through the API holds the reply.
    const reply = `We are looking into it ${Date.now()}`
    await inbox.getByRole('textbox', { name: 'Write a message…' }).fill(reply)
    await inbox.getByRole('button', { name: 'Send reply', exact: true }).click()
    // The composer empties once the reply is sent; until then its text is the same words as the bubble's.
    await expect(inbox.getByRole('textbox', { name: 'Write a message…' })).toHaveValue('')
    await expect(inbox.locator('#dashboard-panel-organization-messages-thread').getByText(reply, { exact: true })).toBeVisible()
    await expect.poll(async () => {
      const transcript = await (await owner.request.get(`${baseURL}/api/messages/${encodeURIComponent(conversation_id)}`)).json() as { entries: Array<{ type: string; body?: string | null }> }
      return transcript.entries.some(entry => entry.type === 'message' && entry.body === reply)
    }).toBe(true)
  } finally {
    await owner.close()
  }
})

test('public Q&A credits a guest question and omits the asker for an owner question', async ({ page, baseURL }, testInfo) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Authoring writes require local D1.')
  const tenant = seededTenant('restaurant')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const endpoint = `/api/editor/organizations/${tenant.organizationId}/qa`
  const ids: string[] = []
  try {
    await loginAs(page.request, baseURL!, 'user-e2e-demo-owner')
    await page.setViewportSize({ width: 375, height: 844 })
    const ownerQuestion = 'What are the kitchen hours?'
    const guestQuestion = 'Can we order a takeaway pizza?'
    const added = page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.request().method() === 'POST')
    expect((await page.goto(`/dashboard/${tenant.slug}/website/qa/new`))?.status()).toBe(200)
    await page.getByRole('textbox', { name: 'Question', exact: true }).fill(ownerQuestion)
    await page.getByRole('textbox', { name: 'Answer', exact: true }).fill('The kitchen opens at eleven.')
    await page.getByTestId('catalog-save').click()
    const authored = await added
    expect(authored.status(), await authored.text()).toBe(201)
    ids.push((await authored.json() as { id: string }).id)
    const guest = await page.request.post(endpoint, { data: { question: guestQuestion, answer: 'Yes, order from the menu.', question_author: 'A diner' } })
    expect(guest.status(), await guest.text()).toBe(201)
    ids.push((await guest.json() as { id: string }).id)

    const publicPage = await openTenantPage(page, `${seededSiteURL('restaurant')}/qa`, seededSiteHeaders('restaurant'))
    expect(publicPage?.status()).toBe(200)
    const question = (name: string) => page.getByRole('heading', { name, exact: true }).locator('..')
    await expect(question(ownerQuestion)).toBeVisible()
    await expect(question(ownerQuestion).getByText(/asked by/i)).toHaveCount(0)
    const byline = question(guestQuestion).getByText(/asked by a diner/i)
    await expect(byline).toBeVisible()
    await byline.scrollIntoViewIfNeeded()
    await saveDashboardFixesEvidence(page, testInfo, 'website-qa-author-375.png')
  } finally {
    try {
      for (const id of ids) {
        const removed = await page.request.delete(`${endpoint}/${id}`)
        expect(removed.status(), await removed.text()).toBe(200)
      }
      if (ids.length) {
        const listed = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'list_qa', args: { organization_id: tenant.organizationId } })
        expect(listed.status(), await listed.text()).toBe(200)
        const { items } = mcpData<{ items: Array<{ id: string }> }>(await listed.json())
        expect(items.filter(item => ids.includes(item.id))).toEqual([])
      }
    } finally { await release() }
  }
})

test('an HTML article opens formatted and a title change leaves its stored body intact', async ({ page, baseURL }, testInfo) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Authoring writes require local D1.')
  const tenant = seededTenant('restaurant')
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const slug = 'from-the-ember-and-slice-kitchen'
  const read = async () => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_blog_post', args: { organization_id: tenant.organizationId, post_id: slug } })
    expect(response.status(), await response.text()).toBe(200)
    return mcpData<{ post: { id: string; title: string; updated_at: string; blocks: Array<{ id: string; type: string; updated_at: string; data: { markdown: string } }> } }>(await response.json()).post
  }
  try {
    await loginAs(page.request, baseURL!, 'user-e2e-demo-owner')
    const before = await read()
    expect(before.blocks[0]?.data.markdown).toContain('<strong>seasonal dishes</strong>')
    const endpoint = `/api/editor/organizations/${tenant.organizationId}/blog/${before.id}`
    try {
      await page.setViewportSize({ width: 375, height: 844 })
      // Opened from the list with the article's document held back: Back is read before the canvas arrives and again after it.
      const blog = `/dashboard/${tenant.slug}/website/blog`
      const articleDocument = resolveDashboardLevels(`${blog}/${before.id}`).at(-1)!.documentPath
      let arrive = () => {}
      const arrived = new Promise<void>(resolve => { arrive = resolve })
      await page.route(url => url.pathname + url.search === articleDocument, async route => { await arrived; await route.continue() })
      expect((await page.goto(blog))?.status()).toBe(200)
      await page.locator(`a[href="${blog}/${before.id}"]`).click()
      const pane = page.locator('#dashboard-panel-blog-article')
      const back = pane.getByRole('link', { name: 'Back', exact: true })
      await expect(back).toBeVisible()
      await expect(pane.getByTestId('editor-insert')).toHaveCount(0)
      const firstBack = (await back.elementHandle())!
      arrive()
      await expect(pane.getByTestId('editor-insert')).toBeVisible()
      expect(await firstBack.evaluate((node, drawn) => node === drawn, await back.elementHandle())).toBe(true)
      const body = page.getByRole('textbox', { name: 'Article body', exact: true }).first()
      await expect(body.locator('strong')).toHaveText('seasonal dishes')
      await saveDashboardFixesEvidence(page, testInfo, 'website-article-formatted-375.png')

      const save = page.getByRole('button', { name: 'Save', exact: true })
      await page.getByRole('textbox', { name: 'Post title', exact: true }).fill(`${before.title} revised`)
      await save.click()
      await expect.poll(async () => (await read()).title).toBe(`${before.title} revised`)
      expect((await read()).blocks).toEqual(before.blocks)
      // The body can be written in again once the form has drawn what it saved.
      await expect(page.getByText('Saved', { exact: true })).toBeVisible()

      await body.press('Control+End')
      await page.keyboard.insertText(' Additional seats are available.')
      await save.click()
      await expect.poll(async () => (await read()).blocks[0]?.data.markdown).toMatch(/\*\*seasonal dishes\*\*.* Additional seats are available\.$/)
      await expect(page.getByText('Saved', { exact: true })).toBeVisible()
      await saveDashboardFixesEvidence(page, testInfo, 'website-article-saved-375.png')

      const publicArticle = await openTenantPage(page, `${seededSiteURL('restaurant')}/blog/${slug}`, seededSiteHeaders('restaurant'))
      expect(publicArticle?.status()).toBe(200)
      // Crawlers that run no scripts read only the served HTML.
      expect(serverSchemaTypes(await publicArticle!.text())).toEqual(expect.arrayContaining(['WebPage', 'BlogPosting', 'BreadcrumbList']))
      await expect(page.getByRole('heading', { name: `${before.title} revised`, exact: true })).toBeVisible()
      await expect(page.getByText(/Additional seats are available\./).locator('strong')).toHaveText('seasonal dishes')
    } finally {
      const saved = await read()
      const restored = await page.request.patch(endpoint, { data: { title: before.title, blocks: before.blocks, updated_at: saved.updated_at } })
      expect(restored.status(), await restored.text()).toBe(200)
      const { post: { updated_at: restoredRevision } } = await restored.json() as { post: { updated_at: string } }
      const wroteBody = saved.blocks[0]?.data.markdown !== before.blocks[0]?.data.markdown
      const expectedBlocks = wroteBody ? before.blocks.map(block => ({ ...block, updated_at: restoredRevision })) : before.blocks
      expect(await read()).toMatchObject({ title: before.title, updated_at: restoredRevision, blocks: expectedBlocks })
    }
  } finally { await release() }
})

for (const collection of ['blog', 'docs'] as const) {
  test(`${collection} SEO keywords persist between the new article editor, metadata editor and MCP`, async ({ page, baseURL }, testInfo) => {
    test.skip(Boolean(process.env.PLAYWRIGHT_PREVIEW_URL), 'Authoring writes require local D1.')
    await page.setViewportSize({ width: 1440, height: 900 })
    const tenant = seededTenant('legal')
    await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
    const root = `/dashboard/${tenant.slug}/website/blog`
    const title = `SEO keywords ${collection} ${Date.now()}`
    type Post = { id: string; seo_keywords: string | null; collection: string }
    const call = async (toolName: string, args: Record<string, unknown>) => {
      const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName, args: { organization_id: tenant.organizationId, ...args } })
      expect(response.status(), await response.text()).toBe(200)
      return mcpData<{ post: Post }>(await response.json()).post
    }
    let id: string | undefined
    try {
      expect((await page.goto(`${root}/new?collection=${collection}`))?.status()).toBe(200)
      await page.getByRole('textbox', { name: 'Post title', exact: true }).fill(title)
      await page.getByRole('textbox', { name: 'Article body', exact: true }).fill('Article keyword editing evidence.')
      await page.getByRole('button', { name: 'Save draft', exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`${root}/(?!new)[^/?]+$`))
      id = new URL(page.url()).pathname.split('/').at(-1)!
      expect(await call('get_blog_post', { post_id: id })).toMatchObject({ id, collection })

      // Everything about the article but its writing is one row each of its settings, opened from the bar.
      const settings = page.getByTestId('editor-settings')
      const row = (name: string) => page.getByTestId(`catalog-setting-${name}`)
      await settings.click()
      await expect(page).toHaveURL(`${root}/${id}/settings`)
      const keywords = page.getByRole('textbox', { name: 'SEO keywords', exact: true })
      const saveKeywords = page.locator('#dashboard-panel-blog-article-seo-keywords').getByRole('button', { name: 'Save', exact: true })
      for (const [stored, typed] of [['', 'Consultation requests, school law'], ['Consultation requests, school law', 'Editor saved keywords']] as const) {
        await row('seo-keywords').click()
        await expect(page).toHaveURL(`${root}/${id}/seo-keywords`)
        await expect(keywords).toHaveValue(stored)
        await keywords.fill(typed)
        await saveKeywords.click()
        await expect.poll(async () => (await call('get_blog_post', { post_id: id! })).seo_keywords).toBe(typed)
        await expect(page).toHaveURL(`${root}/${id}/settings`)
        await expect(row('seo-keywords')).toContainText(typed)
      }

      expect((await call('update_blog_post', { post_id: id, seo_keywords: 'MCP saved keywords' })).seo_keywords).toBe('MCP saved keywords')
      expect((await page.goto(`${root}/${id}/seo-keywords`))?.status()).toBe(200)
      await expect(keywords).toHaveValue('MCP saved keywords')
      await keywords.fill('')
      await saveKeywords.click()
      await expect.poll(async () => (await call('get_blog_post', { post_id: id! })).seo_keywords).toBeNull()
      expect((await page.goto(`${root}/${id}/seo-keywords`))?.status()).toBe(200)
      await expect(keywords).toHaveValue('')

      // The article is written in place: "/" puts a block at the cursor, the bar's + offers the blocks by name, and the keyboard moves the block it is on.
      type Written = Post & { title: string; excerpt: string | null; cover: { asset_id: string } | null; updated_at: string; blocks: Array<{ id: string; type: string; data: Record<string, unknown>; media?: Array<{ asset_id: string }> }> }
      const article = async () => await call('get_blog_post', { post_id: id! }) as Written
      const body = page.getByRole('textbox', { name: 'Article body', exact: true })
      const save = page.getByRole('button', { name: 'Save draft', exact: true })
      const insert = page.getByTestId('editor-insert')
      // The editor takes focus back a frame after a tool ran, and reads a cursor the browser moved once the browser says so: a hand is slower than both.
      const cursorRead = () => page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))) }))
      expect((await page.goto(`${root}/${id}`))?.status()).toBe(200)
      await expect(page.getByText('Saved', { exact: true })).toBeVisible()
      await expect(save).toBeDisabled()
      await body.click()
      // The chosen block's tools format its text.
      const bold = page.getByRole('button', { name: 'Bold', exact: true })
      await body.press('ControlOrMeta+a')
      await bold.click()
      await expect(body.locator('strong')).toHaveText('Article keyword editing evidence.')
      await bold.click()
      await expect(body.locator('strong')).toHaveCount(0)
      // A letter typed at the end and taken back shows the editor has read the cursor there, before Enter acts on it.
      await cursorRead()
      await body.press('End')
      await cursorRead()
      await body.press('x')
      await expect(body).toHaveText('Article keyword editing evidence.x')
      await body.press('Backspace')
      await expect(body).toHaveText('Article keyword editing evidence.')
      await body.press('Enter')
      await body.pressSequentially('/ste')
      await expect(page.getByRole('option')).toHaveCount(1)
      await page.getByRole('option', { name: 'Steps', exact: true }).click()
      await page.getByRole('textbox', { name: 'Step name', exact: true }).fill('Bring the letters')
      await body.last().click()
      await insert.click()
      await page.getByTestId('add-a-block').getByRole('button', { name: 'Divider', exact: true }).click()
      await expect(page.getByTestId('add-a-block')).toHaveCount(0)
      await expect(page.getByTestId('article-block-2')).toBeFocused()
      await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
      const stepsAt = (place: number) => page.getByTestId(`article-block-${place}`).getByRole('textbox', { name: 'Step name', exact: true })
      await expect(stepsAt(2)).toHaveValue('Bring the letters')
      await page.getByTestId('editor-undo').click()
      await expect(stepsAt(1)).toHaveValue('Bring the letters')
      await page.getByTestId('editor-redo').click()
      await expect(stepsAt(2)).toHaveValue('Bring the letters')
      await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
      await save.click()
      await expect(page.getByText('Saved', { exact: true })).toBeVisible()
      const composed = await article()
      expect(composed.blocks.map(block => block.type)).toEqual(['markdown', 'divider', 'how_to'])
      expect(composed.blocks[0]!.data.markdown).toBe('Article keyword editing evidence.')
      expect(composed.blocks[2]!.data).toMatchObject({ steps: [{ name: 'Bring the letters' }] })

      // Saving again changes the same blocks: the canvas took the ids the first save gave them.
      await page.getByRole('textbox', { name: 'Post title', exact: true }).fill(`${title} edited`)
      await save.click()
      await expect.poll(async () => (await article()).title).toBe(`${title} edited`)
      expect((await article()).blocks.map(block => block.id)).toEqual(composed.blocks.map(block => block.id))

      if (collection === 'blog') {
        await page.setViewportSize({ width: 1280, height: 900 })
        expect((await page.goto(`${root}/${id}/settings`))?.status()).toBe(200)
        await expect(row('seo-keywords')).toBeVisible()
        await body.first().click()
        // The title wraps, and the chosen block's tools stand clear of it and of every block.
        const tools = page.getByTestId('block-toolbar-floating')
        await expect(tools).toBeVisible()
        expect(await tools.evaluate(element => {
          const box = element.getBoundingClientRect()
          return [...document.querySelectorAll('[data-testid="article-block-body"], textarea[aria-label="Post title"]')].map(node => node.getBoundingClientRect())
            .filter(other => other.top < box.bottom && other.bottom > box.top).length
        })).toBe(0)
        expect(await page.getByRole('textbox', { name: 'Post title', exact: true }).evaluate(element => element.scrollHeight <= element.clientHeight + 1 && element.clientHeight > 60)).toBe(true)
        // More holds the block's copy and its removal.
        await page.getByTestId('block-more').filter({ visible: true }).click()
        await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click()
        await expect(page.getByTestId('article-block-1').getByRole('textbox', { name: 'Article body', exact: true })).toHaveText('Article keyword editing evidence.')
        // Backspace at the start of its text runs it on into the block above, the cursor staying between the two; undo takes back the letter typed there, then takes the two apart again.
        const copy = page.getByTestId('article-block-1').getByRole('textbox', { name: 'Article body', exact: true })
        await copy.click()
        await cursorRead()
        await copy.press('Home')
        await cursorRead()
        await copy.press('x')
        await expect(copy).toHaveText('xArticle keyword editing evidence.')
        await copy.press('Backspace')
        await expect(copy).toHaveText('Article keyword editing evidence.')
        await copy.press('Backspace')
        await expect(copy).toHaveCount(0)
        await expect(body.first()).toHaveText('Article keyword editing evidence.Article keyword editing evidence.')
        await expect(body.first()).toBeFocused()
        await body.first().press('x')
        await expect(body.first()).toHaveText('Article keyword editing evidence.xArticle keyword editing evidence.')
        await page.getByTestId('editor-undo').click()
        await expect(body.first()).toHaveText('Article keyword editing evidence.Article keyword editing evidence.')
        await page.getByTestId('editor-undo').click()
        await expect(copy).toHaveText('Article keyword editing evidence.')
        await copy.click()
        await page.getByTestId('block-more').filter({ visible: true }).click()
        await page.getByRole('menuitem', { name: 'Remove block', exact: true }).click()
        await expect(page.getByTestId('article-block-1').getByRole('textbox', { name: 'Article body', exact: true })).toHaveCount(0)
        await body.first().click()
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-1280.png', true)
      }

      // On a phone the bar holds its save, the settings and Publish on one line inside the screen.
      await page.setViewportSize({ width: 375, height: 844 })
      expect((await page.goto(`${root}/${id}`))?.status()).toBe(200)
      const boxes = await Promise.all([insert, save, settings, page.getByTestId('catalog-publish')].map(async control => { await expect(control).toBeVisible(); return (await control.boundingBox())! }))
      for (const [at, box] of boxes.entries()) {
        expect(box.x + box.width).toBeLessThanOrEqual(boxes[at + 1]?.x ?? 375)
        expect(Math.abs(box.y + box.height / 2 - boxes[0]!.y - boxes[0]!.height / 2)).toBeLessThanOrEqual(2)
      }
      await settings.click()
      for (const name of ['Status Draft', 'Visibility Listed', 'Category Not set', 'Excerpt Not set', 'SEO keywords Not set']) await expect(page.getByRole('link', { name, exact: true })).toBeVisible()
      if (collection === 'blog') {
        // The cover is the article's own picture, set on its own screen and not a block of its text.
        await row('cover').click()
        await expect(page).toHaveURL(`${root}/${id}/cover`)
        const cover = page.locator('#dashboard-panel-blog-article-cover')
        await cover.getByRole('button', { name: 'Browse your media library', exact: true }).click()
        await page.getByRole('button', { name: 'The waiting room', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Browse your media library', exact: true })).toHaveCount(0)
        await expect(cover.getByRole('button', { name: 'Remove photo', exact: true })).toBeVisible()
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-cover-375.png', true)
        await cover.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(page).toHaveURL(`${root}/${id}/settings`)
        await expect(row('cover')).toContainText('Change')
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-settings-375.png', true)
        const covered = await article()
        expect(covered.cover?.asset_id).toBe(tenant.media['family-gallery-2']!.id)
        expect(covered.blocks.map(block => block.id)).toEqual(composed.blocks.map(block => block.id))
      }
      await row('excerpt').click()
      await expect(page).toHaveURL(`${root}/${id}/excerpt`)
      // An article with no excerpt of its own is introduced by how it opens.
      const excerpt = page.getByRole('textbox', { name: 'Excerpt', exact: true })
      await expect(excerpt).toHaveAttribute('placeholder', 'Article keyword editing evidence.')
      await excerpt.fill('What to bring to a school law consultation.')
      await page.locator('#dashboard-panel-blog-article-excerpt').getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(async () => (await article()).excerpt).toBe('What to bring to a school law consultation.')
      await expect(page).toHaveURL(`${root}/${id}/settings`)
      await expect(row('excerpt')).toContainText('What to bring to a school law consultation.')
      if (collection === 'blog') {
        expect((await page.goto(`${root}/${id}`))?.status()).toBe(200)
        await body.first().click()
        await expect(page.getByTestId('block-toolbar')).toBeVisible()
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-writing-375.png', true)
        // Its first translation carries every section's words; one left blank is named and nothing is saved.
        await call('add_organization_language', { locale: 'es' })
        expect((await page.goto(`${root}/${id}?editMode=translations&locale=es`))?.status()).toBe(200)
        await page.getByTestId('localize-field-title').fill('Palabras clave')
        await page.getByTestId(`localize-field-content:${composed.blocks[0]!.id}:markdown`).fill('Pruebas de edición.')
        await page.getByTestId('localize-save').click()
        await expect(page.getByRole('alert')).toHaveText('Translate “Name · Bring the letters” before saving.')
        await page.getByTestId(`localize-field-content:${composed.blocks[2]!.id}:steps.0.name`).fill('Traiga las cartas')
        await expect(page.getByRole('alert')).toHaveCount(0)
        await page.getByTestId('localize-save').click()
        await expect(page.getByTestId('translation-sheet')).toHaveCount(0)
        const translated = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_resource_localization', args: { organization_id: tenant.organizationId, resource_type: 'content_document', resource_id: id, locale: 'es' } })
        expect(translated.status(), await translated.text()).toBe(200)
        expect(mcpData<{ localization: { title: string; blocks: Array<{ source_block_id: string; type: string; data: unknown }> } }>(await translated.json()).localization).toMatchObject({ title: 'Palabras clave', blocks: [
          { source_block_id: composed.blocks[0]!.id, type: 'markdown', data: { markdown: 'Pruebas de edición.' } }, { source_block_id: composed.blocks[1]!.id, type: 'divider' },
          { source_block_id: composed.blocks[2]!.id, type: 'how_to', data: { steps: [{ name: 'Traiga las cartas' }] } }
        ] })
        // The empty line under the last section offers what can be added.
        expect((await page.goto(`${root}/${id}`))?.status()).toBe(200)
        await body.last().click()
        await insert.click()
        const sheet = page.getByTestId('add-a-block')
        await expect(sheet.getByRole('heading', { name: 'Add a block', exact: true })).toBeVisible()
        // The sheet has risen to the foot of the screen, and every block is on it.
        await expect.poll(async () => { const box = await sheet.boundingBox(); return box && Math.round(box.y + box.height) }).toBe(844)
        await expect(sheet.getByRole('button', { name: 'Divider', exact: true })).toBeInViewport({ ratio: 1 })
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-add-a-block-375.png', true)
        await sheet.getByTestId('dashboard-sheet-close').click()
        await expect(sheet).toHaveCount(0)
        // "/" on that line offers the same, its first ready for Enter.
        await body.last().click()
        await body.last().press('/')
        await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-slash-375.png', true)
        await body.last().press('ArrowDown')
        await expect(page.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true')
        await body.last().press('ArrowUp')
        await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
        await body.last().press('Enter')
        const photo = page.getByTestId('article-block-3')
        await expect(photo.getByRole('button', { name: 'Upload', exact: true })).toBeVisible()
        await expect(photo).toBeFocused()
        await saveDashboardFixesEvidence(page, testInfo, 'article-editor-photo-375.png', true)
        await photo.press('Backspace')
        await expect(photo.getByRole('button', { name: 'Upload', exact: true })).toHaveCount(0)
        // Moving a section takes its translation with it.
        await page.getByTestId('article-block-0').getByRole('textbox', { name: 'Article body', exact: true }).click()
        for (const place of [1, 2]) {
          await page.keyboard.press('ControlOrMeta+Shift+ArrowDown')
          const moved = page.getByTestId(`article-block-${place}`).getByRole('textbox', { name: 'Article body', exact: true })
          await expect(moved).toHaveText('Article keyword editing evidence.')
          await expect(moved).toBeFocused()
        }
        await save.click()
        await expect(page.getByText('Saved', { exact: true })).toBeVisible()
        expect((await article()).blocks.map(block => block.id)).toEqual([1, 2, 0].map(index => composed.blocks[index]!.id))
        expect((await page.goto(`${root}/${id}?editMode=translations&locale=es`))?.status()).toBe(200)
        await expect(page.getByTestId(`localize-field-content:${composed.blocks[0]!.id}:markdown`)).toHaveValue('Pruebas de edición.')
        await expect(page.getByTestId(`localize-field-content:${composed.blocks[2]!.id}:steps.0.name`)).toHaveValue('Traiga las cartas')
        expect((await page.goto(`${root}/${id}/category`))?.status()).toBe(200)
        await expect(page.getByRole('combobox', { name: 'Category', exact: true })).toBeVisible()
        // A callout and a gallery written elsewhere are edited here like the rest.
        const { office, attorney } = tenant.media
        const callout = 'Bring every letter the school sent you.'
        await call('update_blog_post', { post_id: id, updated_at: (await article()).updated_at, blocks: [
          { type: 'callout', data: { title: 'Before you come', body: 'Bring your letters.' } },
          { type: 'gallery', data: {}, media: [{ asset_id: office!.id, slot: 'gallery' }, { asset_id: attorney!.id, slot: 'gallery' }] },
        ] })
        expect((await page.goto(`${root}/${id}`))?.status()).toBe(200)
        await page.getByRole('textbox', { name: 'Message', exact: true }).fill(callout)
        const gallery = page.getByTestId('article-block-1')
        await gallery.click({ position: { x: 20, y: 20 } })
        await gallery.getByRole('button', { name: 'Remove photo', exact: true }).first().click()
        await gallery.getByRole('button', { name: 'Media library', exact: true }).click()
        await page.getByRole('button', { name: 'The waiting room', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Browse your media library', exact: true })).toHaveCount(0)
        await expect(gallery.getByRole('button', { name: 'Remove photo', exact: true })).toHaveCount(2)
        await save.click()
        await expect(page.getByText('Saved', { exact: true })).toBeVisible()
        const illustrated = await article()
        expect(illustrated.blocks[0]).toMatchObject({ type: 'callout', data: { title: 'Before you come', body: callout } })
        expect(illustrated.blocks[1]!.media!.map(item => item.asset_id)).toEqual([attorney!.id, tenant.media['family-gallery-2']!.id])
        expect((await page.goto(`${root}/${id}`))?.status()).toBe(200)
        await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(callout)
        await gallery.click({ position: { x: 20, y: 20 } })
        await expect(gallery.getByRole('button', { name: 'Remove photo', exact: true })).toHaveCount(2)
        // A photo still on its way up is part of the article: the writing goes on, and what ends it waits. Opening the settings then saves both.
        const uploads = (url: URL) => url.pathname.endsWith('/media/upload')
        let land = () => {}
        const landed = new Promise<void>(resolve => { land = resolve })
        await page.route(uploads, async route => { await landed; await route.continue() })
        const chooser = page.waitForEvent('filechooser')
        await gallery.getByRole('button', { name: 'Upload', exact: true }).click()
        const uploaded = page.waitForResponse(response => uploads(new URL(response.url())))
        await (await chooser).setFiles({ name: 'consultation-room.avif', mimeType: 'image/avif', buffer: await readFile('tests/e2e/seed/media/office.avif') })
        const message = page.getByRole('textbox', { name: 'Message', exact: true })
        await message.fill('Written while the photo went up.')
        await expect(save).toBeDisabled()
        await expect(settings).toBeDisabled()
        await expect(page.getByTestId('catalog-publish')).toBeDisabled()
        land()
        const { asset_id } = await (await uploaded).json() as { asset_id: string }
        // The writing chose the message; a gallery's photos are removed while it is the chosen block.
        await expect(settings).toBeEnabled()
        await gallery.click({ position: { x: 20, y: 20 } })
        await expect(gallery.getByRole('button', { name: 'Remove photo', exact: true })).toHaveCount(3)
        await page.unroute(uploads)
        await settings.click()
        await expect(page).toHaveURL(`${root}/${id}/settings`)
        const kept = await article()
        expect(kept.blocks[0]!.data.body).toBe('Written while the photo went up.')
        expect(kept.blocks[1]!.media!.map(item => item.asset_id)).toEqual([attorney!.id, tenant.media['family-gallery-2']!.id, asset_id])
        // Browser Back can be cancelled without losing the draft. Discard leaves the saved article in history.
        const listUrl = `${root}?collection=blog`
        const articleUrl = `${root}/${id}`
        const leave = page.getByRole('dialog', { name: 'Save before you leave?', exact: true })
        for (const [answer, words, stored] of [['Discard', 'Not kept.', 'Written while the photo went up.'], ['Save draft', 'Kept on the way out.', 'Kept on the way out.']] as const) {
          expect((await page.goto(listUrl))?.status()).toBe(200)
          await page.getByRole('link').filter({ hasText: `${title} edited` }).first().click()
          await expect(page).toHaveURL(articleUrl)
          await message.fill(words)
          await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
          await page.evaluate(() => history.back())
          await expect(leave).toBeVisible()
          await expect(page).toHaveURL(articleUrl)
          if (answer === 'Discard') {
            for (const close of ['Close', 'Escape']) {
              if (close === 'Close') await leave.getByRole('button', { name: 'Close', exact: true }).click()
              else await page.keyboard.press('Escape')
              await expect(leave).toBeHidden()
              await expect(page).toHaveURL(articleUrl)
              await expect(message).toHaveValue(words)
              await page.evaluate(() => history.back())
              await expect(leave).toBeVisible()
            }
          }
          await leave.getByRole('button', { name: answer, exact: true }).click()
          await expect(page).toHaveURL(listUrl)
          const persisted = await article()
          expect(persisted.blocks[0]!.data.body).toBe(stored)
          if (answer === 'Discard') {
            expect(persisted.updated_at).toBe(kept.updated_at)
            expect(persisted.blocks[1]!.media!.map(item => item.asset_id)).toEqual(kept.blocks[1]!.media!.map(item => item.asset_id))
            await page.evaluate(() => history.forward())
            await expect(page).toHaveURL(articleUrl)
            await expect(message).toHaveValue(stored)
          }
        }
        expect((await page.goto(`${root}/${id}/settings`))?.status()).toBe(200)
        await expect(page.getByTestId('catalog-languages')).toContainText(/English · \d of \d translated/)
      }
      await row('seo-keywords').click()
      await expect(page).toHaveURL(`${root}/${id}/seo-keywords`)
      // On a phone the keywords screen is a sheet named as its field is, so the field is found as the text box it is.
      await expect(page.getByRole('textbox', { name: 'SEO keywords', exact: true })).toHaveValue('')
    } finally {
      if (id) {
        const removed = await page.request.delete(`/api/editor/organizations/${tenant.organizationId}/blog/${id}`)
        expect(removed.status(), await removed.text()).toBe(200)
      }
    }
  })
}
