import { updateOrganizationSettingsFields } from '../../server/utils/organization-settings.ts'
import { parseSiteNavigation, siteNavigationRevision } from '../../utils/site-navigation.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { HTTPError } from 'nitro'
import { createContentDocumentWithBlocks, updateContentDocument } from '../../server/utils/content/documents.ts'
import { searchPublicResources } from '../../server/utils/public-search.ts'
import { listSocialCardOwners } from '../../server/utils/social-card.ts'
import { deleteBlogPost, getPublishedBlogPost, readPublicArticleCollection } from '../../server/utils/content/publishing.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { createDb, executeBatch } from '../../server/db/index.ts'
import { prepareOrganizationLocalizationProgress } from '../../server/utils/organization-localization-opportunities.ts'
import { recordTenantPageview, resolvePublicPageIdentity } from '../../server/utils/pageview-tracking.ts'
import { deleteLocalization, findResourceLocalization, putLocalizationForAuthoring, putResourceLocalization, resolveLocalizedPublicRoute } from '../../server/utils/localization.ts'
import { readTranslation, writeTranslation } from '../../server/utils/dashboard-localization.ts'
import { createTenantPage, getPublishedTenantPage } from '../../server/utils/content/pages.ts'
import { createProduct, setProductLocation } from '../../server/utils/product-management.ts'
import { addOrganizationLanguage, disableOrganizationLanguage, publishOrganizationLanguage } from '../../server/utils/organization-languages.ts'
import { applySchema } from './support/schema.ts'

test('public discovery resolves translations through current publication owners', { timeout: 60_000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'content-discovery-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'content-discovery-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const env = { ...await runtime.getBindings<CloudflareEnv>(), BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example',
      STRIPE_SECRET_KEY: 'sk_test_local_d1_no_stripe_requests', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example' }
    await applySchema(db)
    for (const id of ['platform', 'tenant', 'other']) {
      // Blawby's own organization is the one running the platform template.
      // Public sites: discovery serves only a tenant that finished onboarding.
      await db.prepare(`INSERT INTO organization (id,name,slug,subdomain,theme_id,vertical, default_currency, timezone, onboarding_status) VALUES (?,?,?,?,?,?, 'USD', 'UTC', 'active')`)
        .bind(id, id, id, id, id === 'platform' ? 'blawby-theme-v1' : 'tenant-theme-v1', id === 'platform' ? 'agency' : 'restaurant').run()
      for (const locale of ['en', 'th']) await db.prepare('INSERT INTO organization_locales (id,organization_id,locale,is_source,status) VALUES (?,?,?,?,?)')
        .bind(id + locale, id, locale, Number(locale === 'en'), 'published').run()
    }
    // Documentation is the platform organization's docs article collection.
    await createContentDocumentWithBlocks(db, { id: 'guide', organizationId: 'platform', kind: 'article', rowRole: 'root', locale: 'en',
      title: 'guide', slug: 'guide', summary: 'guide summary', status: 'published', publishedAt: '2026-01-01T00:00:00.000Z', visibility: 'listed',
      metadata: { collection: 'docs', category: 'Getting Started' },
    }, [{ id: 'guide-body', type: 'markdown', data: { markdown: 'guide exact body', editor_mode: 'rich' } }])
    for (const [id, org] of [['news', 'platform'], ['tenant-story', 'tenant'], ['other-story', 'other']] as const) {
      await createContentDocumentWithBlocks(db, { id, organizationId: org, kind: 'article', rowRole: 'root', locale: 'en',
        title: id, slug: id, summary: id + ' summary', metadata: { collection: 'blog', category: 'Marketing' }, status: 'published', publishedAt: '2026-01-01T00:00:00.000Z', visibility: 'listed',
      }, [{ id: id + '-body', type: 'markdown', data: { markdown: id + ' exact body', editor_mode: 'rich' } }])
    }
    for (const [id, path] of [['home', '/'], ['about', '/about']]) await createContentDocumentWithBlocks(db, {
      id, organizationId: 'tenant', kind: 'page', rowRole: 'root', locale: 'en', title: id, path,
      metadata: { page_type: 'custom' },
    }, id === 'home' ? [{ id: 'home-body', type: 'markdown', data: { markdown: 'Seasonal cooking.', editor_mode: 'rich' } }] : [])
    await createContentDocumentWithBlocks(db, { id: 'hidden', organizationId: 'tenant',
      kind: 'article', rowRole: 'root', locale: 'en', title: 'Hidden', slug: 'hidden', status: 'published', publishedAt: '2026-01-01T00:00:00.000Z', visibility: 'unlisted' }, [])
    await createContentDocumentWithBlocks(db, { id: 'unpublished', organizationId: 'tenant', kind: 'article', rowRole: 'root',
      locale: 'en', title: 'Unpublished', slug: 'unpublished', status: 'draft', visibility: 'listed' }, [])
    await createContentDocumentWithBlocks(db, { id: 'story-th', organizationId: 'tenant', kind: 'article', rowRole: 'representation',
      rootId: 'tenant-story', locale: 'th', title: 'Translated story', summary: 'Translated summary' }, [])
    assert.deepEqual((await searchPublicResources(db, 'exact body', { surface: 'tenant_blog', organizationId: 'tenant' })).map(result => result.path), ['/blog/tenant-story'])
    assert.deepEqual((await searchPublicResources(db, 'other-story', { surface: 'tenant_blog', organizationId: 'tenant' })).map(result => result.path), [])
    for (const query of ['hidden', 'unpublished']) {
      assert.deepEqual(await searchPublicResources(db, query, { surface: 'tenant_blog', organizationId: 'tenant' }), [])
    }
    assert.equal((await searchPublicResources(db, 'guide exact body', { surface: 'help' }))[0]?.path, '/docs/guide')
    const cards = await listSocialCardOwners(db)
    assert(cards.some(owner => owner.owner_type === 'content_document' && owner.owner_id === 'guide'))
    assert(cards.some(owner => owner.owner_type === 'content_document' && owner.owner_id === 'about'))
    assert(!cards.some(owner => owner.owner_type === 'content_document' && ['home', 'unpublished'].includes(owner.owner_id)))
    // An article belongs to one collection: the doc is read, listed and addressed only as a doc.
    assert.deepEqual(((await readPublicArticleCollection(db, env, 'platform', 'docs', 'en')).posts).map(row => row.id), ['guide'])
    assert.deepEqual(((await readPublicArticleCollection(db, env, 'platform', 'blog', 'en')).posts).map(row => row.id), ['news'])
    assert.equal((await getPublishedBlogPost(db, 'platform', 'docs', 'guide', 'en', env))?.id, 'guide')
    assert.equal(await getPublishedBlogPost(db, 'platform', 'blog', 'guide', 'en', env), null)
    // A translation saved from the dashboard changes its words alone, reads in the article's order and needs no words where the article has none.
    await db.prepare("INSERT INTO user (id,name,email) VALUES ('translator','Translator','translator@example.test')").run()
    const words = { id: 'words', type: 'markdown', data: { markdown: 'Opening hours', editor_mode: 'rich' } }
    const visit = { id: 'visit', type: 'cta', data: { title: 'Visit us', url: '/visit' } }
    const { document: guide } = await createContentDocumentWithBlocks(db, { id: 'visiting', organizationId: 'tenant', kind: 'article', rowRole: 'root', locale: 'en',
      title: 'Visiting', slug: 'visiting', status: 'published', publishedAt: '2026-01-01T00:00:00.000Z', visibility: 'listed', metadata: { collection: 'blog' } }, [words, visit])
    await createContentDocumentWithBlocks(db, { id: 'visiting-th', organizationId: 'tenant', kind: 'article', rowRole: 'representation', rootId: guide.id, locale: 'th', title: 'Old title' }, [
      { id: 'words-th', source_block_id: 'words', type: 'markdown', data: { markdown: 'Old hours', editor_mode: 'rich' } },
      { id: 'visit-th', source_block_id: 'visit', type: 'cta', data: { title: 'Old visit', url: '/th/visit' } }])
    const translation = { organizationId: 'tenant', resourceType: 'content_document', resourceId: guide.id, locale: 'th', fields: [{ key: 'title' }] }
    const table = '| Day | Hours |\n| --- | --- |\n| Mon | 9 |'
    await writeTranslation(env, db, translation, { title: 'New title', 'content:words:markdown': table, 'content:visit:title': 'New visit' }, (await readTranslation(env, db, translation)).revision, 'translator', 'en')
    await updateContentDocument(db, guide.id, { updated_at: guide.updated_at, blocks: [visit, words] })
    const localized = await getPublishedBlogPost(db, 'tenant', 'blog', 'visiting', 'th', env)
    assert.equal(localized?.title, 'New title')
    assert.deepEqual((localized?.blocks as Array<{ data: unknown }>).map(block => block.data), [{ title: 'New visit', url: '/th/visit' }, { markdown: table, editor_mode: 'source' }])
    await deleteBlogPost(db, guide.id, 'tenant')
    const wordless = { ...translation, resourceId: 'hidden' }
    await writeTranslation(env, db, wordless, { title: 'Hidden title' }, undefined, 'translator', 'en')
    assert.equal((await readTranslation(env, db, wordless)).values.title, 'Hidden title')
    // The same authored translations and public discovery work without a subscription.
    assert.equal(await db.prepare("SELECT count(*) AS count FROM subscription WHERE referenceId = 'tenant'").first<number>('count'), 0)
    await db.prepare("INSERT INTO user (id,name,email) VALUES ('discovery-owner','Discovery owner','discovery@example.test')").run()
    for (const [id, org, slug, status] of [
      ['branch', 'tenant', 'branch', 'active'], ['empty', 'tenant', 'empty', 'active'],
      ['hidden-branch', 'tenant', 'hidden', 'inactive'], ['foreign-branch', 'other', 'foreign', 'active'],
    ]) await db.prepare('INSERT INTO business_locations (id,organization_id,slug,title,status,timezone) VALUES (?,?,?,?,?,?)')
      .bind(id, org, slug, slug, status, 'UTC').run()
    for (const id of ['branch', 'empty', 'hidden-branch']) await putResourceLocalization(env, createDb(db), {
      organizationId: 'tenant', resourceType: 'business_location', resourceId: id, locale: 'th',
      values: { title: `Translated ${id}` }, userId: 'discovery-owner',
    })
    const experience = await createProduct(createDb(db), { env, organizationId: 'tenant', actor: { actorId: 'discovery-owner' },
      product: { kind: 'experience', name: 'Branch workshop', active: true, order_url: 'https://booking.example/workshop' }, publication: { published: true } })
    await setProductLocation(createDb(db), { env, organizationId: 'tenant', productId: experience.id, locationId: 'branch',
      active: true, published: true, actor: { actorId: 'discovery-owner' } })
    const translationTarget = { organizationId: 'tenant', resourceType: 'product', resourceId: experience.id, locale: 'th', userId: 'discovery-owner' }
    const initial = await putResourceLocalization(env, createDb(db), { ...translationTarget, expectedResourceUpdatedAt: null, values: { name: 'Initial translation' } })
    await assert.rejects(putResourceLocalization(env, createDb(db), { ...translationTarget, expectedResourceUpdatedAt: null, values: { name: 'Stale creation' } }), { status: 409 })
    const savedTranslation = await putResourceLocalization(env, createDb(db), { ...translationTarget, expectedResourceUpdatedAt: initial.updated_at, values: { name: 'Translated branch workshop' } })
    assert.notEqual(savedTranslation.updated_at, initial.updated_at)
    await assert.rejects(putResourceLocalization(env, createDb(db), { ...translationTarget, expectedResourceUpdatedAt: initial.updated_at, values: { name: 'Stale edit' } }), { status: 409 })
    const readback = await findResourceLocalization(db, 'tenant', 'product', experience.id, 'th')
    assert.deepEqual(readback?.values, { name: 'Translated branch workshop' })
    assert.equal(readback?.updated_at, savedTranslation.updated_at)
    await createContentDocumentWithBlocks(db, { id: 'branch-qa', organizationId: 'tenant', kind: 'qa', rowRole: 'root', locale: 'en',
      locationId: 'branch', title: 'Where is the workshop?', summary: 'At this branch.', status: 'published', source: 'manual' }, [])
    await createContentDocumentWithBlocks(db, { id: 'branch-qa-th', organizationId: 'tenant', kind: 'qa', rowRole: 'representation', rootId: 'branch-qa',
      locale: 'th', title: 'Translated question', summary: 'Translated answer' }, [])
    // Complete built-in routes derive their localized paths; authored pages still
    // require a published representation. The collector stores the actual visit.
    const identityInput = { organizationId: 'tenant', requestedLocale: null, themeId: 'tenant-theme-v1', vertical: 'restaurant' }
    const officeInput = { ...identityInput, vertical: 'service' }
    // Basic sites add, author, publish and revise a language through the same
    // writers. Only authored content and publication state control visibility.
    await addOrganizationLanguage(createDb(db), env, { organizationId: 'tenant', locale: 'ja' })
    assert.deepEqual(await db.prepare("SELECT locale, status, is_source FROM organization_locales WHERE organization_id = 'tenant' AND locale = 'ja'").first(),
      { locale: 'ja', status: 'disabled', is_source: 0 })
    assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: '/ja' }), null)
    await assert.rejects(publishOrganizationLanguage(createDb(db), env, { organizationId: 'tenant', locale: 'ja' }),
      (error: unknown) => error instanceof HTTPError && error.statusCode === 409 && error.data?.code === 'LOCALIZATION_VALIDATION_FAILED')
    await assert.rejects(createTenantPage(createDb(db), { env, organizationId: 'tenant', userId: 'discovery-owner',
      data: { path: '/contact', title: 'Additional source page', blocks: [] },
    }), (error: unknown) => error instanceof HTTPError && error.statusCode === 402)
    // Creating a translation through the page editor/MCP page boundary must not
    // charge the existing source page's custom-page capability again.
    await createTenantPage(createDb(db), { env, organizationId: 'tenant', userId: 'discovery-owner',
      data: { page_id: 'home', locale: 'ja', path: '/', title: 'ご来店をお待ちしています',
        blocks: [{ id: 'home-ja-body', source_block_id: 'home-body', type: 'markdown', data: { markdown: '旬の料理をお楽しみください。', editor_mode: 'rich' } }],
      },
    })
    const homeTranslation = { organizationId: 'tenant', resourceType: 'page', resourceId: 'home', locale: 'ja', fields: [] }
    const { values } = await readTranslation(env, db, homeTranslation)
    assert.equal(values.title, 'ご来店をお待ちしています')
    assert.equal(values['content:home-body:markdown'], '旬の料理をお楽しみください。')
    assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: '/ja' }), null)
    const labelFreeNavigation = parseSiteNavigation({ header: [{ target: { page_id: 'home' } }] })
    assert.equal((await updateOrganizationSettingsFields(db, env, 'tenant', {
      navigation: labelFreeNavigation, expected_navigation_revision: siteNavigationRevision(null),
    }, 'discovery-owner')).status, 200)
    assert.deepEqual(JSON.parse((await db.prepare("SELECT json_extract(settings_json, '$.config.navigation') AS navigation FROM organization WHERE id = 'tenant'").first<string>('navigation'))!), labelFreeNavigation)
    assert.equal(await findResourceLocalization(db, 'tenant', 'organization', 'tenant', 'ja'), null)
    await publishOrganizationLanguage(createDb(db), env, { organizationId: 'tenant', locale: 'ja' })
    assert.equal(await db.prepare("SELECT status FROM organization_locales WHERE organization_id = 'tenant' AND locale = 'ja'").first('status'), 'published')
    assert.equal(await findResourceLocalization(db, 'tenant', 'organization', 'tenant', 'ja'), null)
    await disableOrganizationLanguage(createDb(db), { organizationId: 'tenant', locale: 'ja' })
    const navigation = parseSiteNavigation({ header: [{ label: 'Read & learn', target: { path: '/about' } }] })
    const navigationUpdate = { navigation, expected_navigation_revision: siteNavigationRevision(labelFreeNavigation) }
    const rejectedNavigation = await updateOrganizationSettingsFields(db, env, 'tenant', navigationUpdate, 'discovery-owner')
    assert.equal(rejectedNavigation.status, 409)
    assert.equal(rejectedNavigation.data.code, 'LOCALIZATION_VALIDATION_FAILED')
    assert.deepEqual(rejectedNavigation.data.missing, ['th: navigation.Read & learn'])
    assert.deepEqual(JSON.parse((await db.prepare("SELECT json_extract(settings_json, '$.config.navigation') AS navigation FROM organization WHERE id = 'tenant'").first<string>('navigation'))!), labelFreeNavigation)
    await putResourceLocalization(env, createDb(db), { organizationId: 'tenant', resourceType: 'organization', resourceId: 'tenant', locale: 'th',
      values: { navigation: { 'Read & learn': 'อ่านและเรียนรู้' } }, userId: 'discovery-owner' })
    assert.equal((await updateOrganizationSettingsFields(db, env, 'tenant', navigationUpdate, 'discovery-owner')).status, 200)
    assert.deepEqual(JSON.parse((await db.prepare("SELECT json_extract(settings_json, '$.config.navigation') AS navigation FROM organization WHERE id = 'tenant'").first<string>('navigation'))!), navigation)
    await assert.rejects(publishOrganizationLanguage(createDb(db), env, { organizationId: 'tenant', locale: 'ja' }), (error: unknown) => {
      assert(error instanceof HTTPError)
      assert.equal(error.statusCode, 422)
      assert.equal(error.data?.code, 'LOCALIZATION_VALIDATION_FAILED')
      assert.deepEqual(error.data?.missing, ['navigation.Read & learn'])
      return true
    })
    const organizationTranslation = { organizationId: 'tenant', resourceType: 'organization', resourceId: 'tenant', locale: 'ja', userId: 'discovery-owner' }
    await putResourceLocalization(env, createDb(db), { ...organizationTranslation, values: { navigation: { 'Read & learn': '読む・学ぶ' } } })
    await publishOrganizationLanguage(createDb(db), env, { organizationId: 'tenant', locale: 'ja' })
    await assert.rejects(putResourceLocalization(env, createDb(db), { ...organizationTranslation, values: { name: 'Translated name' } }),
      (error: unknown) => error instanceof HTTPError && error.statusCode === 422 && error.data?.code === 'LOCALIZATION_VALIDATION_FAILED')
    await assert.rejects(deleteLocalization(env, createDb(db), organizationTranslation),
      (error: unknown) => error instanceof HTTPError && error.statusCode === 409 && error.data?.code === 'LOCALIZATION_VALIDATION_FAILED')
    assert.deepEqual((await findResourceLocalization(createDb(db), 'tenant', 'organization', 'tenant', 'ja'))?.values.navigation, { 'Read & learn': '読む・学ぶ' })

    assert.deepEqual(await db.prepare("SELECT status, is_source FROM organization_locales WHERE organization_id = 'tenant' AND locale = 'ja'").first(),
      { status: 'published', is_source: 0 })
    const publishedHome = await getPublishedTenantPage(createDb(db), 'tenant', '/', 'ja')
    assert(publishedHome)
    assert.equal(publishedHome.title, 'ご来店をお待ちしています')
    assert.deepEqual(publishedHome.blocks.map(block => [block.type, block.data.markdown]), [['markdown', '旬の料理をお楽しみください。']])
    assert.equal((await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: '/ja' }))?.documentId, publishedHome.id)
    await putLocalizationForAuthoring(env, db, { organizationId: 'tenant', resourceType: 'content_document', resourceId: 'home', locale: 'ja',
      values: { title: '季節の料理をどうぞ' }, userId: 'discovery-owner', expectedUpdatedAt: publishedHome.updated_at,
    })
    assert.equal((await getPublishedTenantPage(createDb(db), 'tenant', '/', 'ja'))?.title, '季節の料理をどうぞ')
    await writeTranslation(env, db, homeTranslation, {
      title: '季節の料理をどうぞ', 'content:home-body:markdown': '本日のおすすめをご覧ください。',
    }, undefined, 'discovery-owner', 'en')
    assert.equal((await getPublishedTenantPage(createDb(db), 'tenant', '/', 'ja'))?.blocks[0]?.data.markdown, '本日のおすすめをご覧ください。')
    await assert.rejects(readTranslation(env, db, { ...homeTranslation, locale: 'en' }),
      (error: unknown) => error instanceof HTTPError && error.statusCode === 422 && error.data?.code === 'LOCALIZATION_VALIDATION_FAILED')
    assert.equal(await db.prepare("SELECT title FROM content_documents WHERE id = 'home'").first<string>('title'), 'home')
    assert.equal(await db.prepare("SELECT count(*) AS count FROM subscription WHERE referenceId = 'tenant'").first<number>('count'), 0)
    await disableOrganizationLanguage(createDb(db), { organizationId: 'tenant', locale: 'ja' })
    assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: '/ja' }), null)
    assert.equal((await getPublishedTenantPage(createDb(db), 'tenant', '/', 'ja'))?.title, '季節の料理をどうぞ')
    assert.deepEqual(await resolvePublicPageIdentity(env, createDb(db), { ...officeInput, pagePath: '/locations/branch' }), {
      publicPath: '/locations/branch', sourcePath: '/locations/branch', locale: 'en', locationId: 'branch',
      pageId: null, documentId: null, pageType: null, recipe: null, productId: null,
    })
    for (const path of ['/locations/hidden', '/locations/foreign', '/locations/missing']) {
      assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...officeInput, pagePath: path }), null, path)
    }
    for (const path of ['/th/menu', '/th/experiences', '/th/contact', '/th/qa']) {
      const identity = await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: path })
      assert(identity, path)
      assert.deepEqual(identity, { publicPath: path, sourcePath: path.slice(3), locale: 'th',
        locationId: null, pageId: null, documentId: null, pageType: null, recipe: null, productId: null })
      const eventId = crypto.randomUUID()
      await recordTenantPageview(db, { eventId, organizationId: 'tenant', timezone: 'UTC', pagePath: identity.publicPath,
        sourcePath: identity.sourcePath, locale: identity.locale, referrerHost: null, attribution: {}, internalHosts: [],
        userAgent: 'Desktop', ipHash: 'proof', sessionId: 'localized-visit', visitorId: 'localized-visitor',
        country: null, region: null, city: null, locationId: identity.locationId, pageId: identity.pageId,
        documentId: identity.documentId, pageType: identity.pageType, recipe: identity.recipe, productId: identity.productId,
        now: '2026-10-13T00:00:00.000Z' })
      assert.deepEqual(await db.prepare("SELECT page_path, payload_json ->> '$.source_path' AS source_path, payload_json ->> '$.locale' AS locale FROM analytics_events WHERE id = ?").bind(eventId).first(),
        { page_path: path, source_path: path.slice(3), locale: 'th' })
    }
    for (const path of ['/th', '/th/about', '/fr/menu', '/th/experiences/missing', '/th/unpublished', '/th/reservations']) {
      assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: path }), null, path)
    }
    // The other tenant also has published Thai, so its built-in menu is available
    // without a subscription. It still cannot resolve this tenant's location.
    assert.deepEqual(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, organizationId: 'other', pagePath: '/th/menu' }), {
      publicPath: '/th/menu', sourcePath: '/menu', locale: 'th', locationId: null,
      pageId: null, documentId: null, pageType: null, recipe: null, productId: null,
    })
    assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, organizationId: 'other', pagePath: '/th/locations/branch/contact' }), null)
    // A section is owned by the location's translation, not by a second
    // resource_localizations row for every child URL. Both readers use it.
    for (const section of ['experiences', 'qa', 'contact']) {
      const path = `/th/locations/branch/${section}`
      const route = await resolveLocalizedPublicRoute(env, createDb(db), 'tenant', path)
      assert.equal(route.representation.resource_id, 'branch')
      assert.equal(route.representation.resource_type, 'business_location')
      assert.deepEqual(route.locale_representations.map(item => [item.locale, item.route_path, item.source]), [
        ['en', `/locations/branch/${section}`, 'source'], ['th', path, 'localized'],
      ])
      const identity = await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: path })
      assert.deepEqual(identity, { publicPath: path, sourcePath: `/locations/branch/${section}`, locale: 'th',
        locationId: 'branch', pageId: null, pageType: null, recipe: null, documentId: null, productId: null })
      assert(identity)
      const eventId = crypto.randomUUID()
      await recordTenantPageview(db, { eventId, organizationId: 'tenant', timezone: 'UTC', pagePath: identity.publicPath,
        sourcePath: identity.sourcePath, locale: identity.locale, referrerHost: null, attribution: {}, internalHosts: [],
        userAgent: 'Desktop', ipHash: 'proof', sessionId: 'localized-visit', visitorId: 'localized-visitor',
        country: null, region: null, city: null, locationId: identity.locationId, pageId: identity.pageId,
        documentId: identity.documentId, pageType: identity.pageType, recipe: identity.recipe, productId: identity.productId,
        now: '2026-10-13T00:00:00.000Z' })
      assert.deepEqual(await db.prepare("SELECT page_path, location_id, payload_json ->> '$.source_path' AS source_path, payload_json ->> '$.locale' AS locale FROM analytics_events WHERE id = ?").bind(eventId).first(),
        { page_path: path, location_id: 'branch', source_path: `/locations/branch/${section}`, locale: 'th' })
    }
    for (const path of ['/th/locations/branch/unknown', '/th/locations/branch/photos', '/th/locations/empty/experiences',
      '/th/locations/hidden/contact', '/th/locations/foreign/contact', '/fr/locations/branch/experiences']) {
      assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: path }), null, path)
    }
    assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, requestedLocale: 'en', pagePath: '/th/locations/branch/experiences' }), null)
    const translated = (await readPublicArticleCollection(db, env, 'tenant', 'blog', 'th')).posts
    assert.deepEqual(translated.map(row => [row.id, row.title, row.excerpt, row.slug]), [
      ['tenant-story', 'Translated story', 'Translated summary', 'tenant-story'],
    ])
    const source = await db.prepare("SELECT updated_at FROM content_documents WHERE id = 'tenant-story'").first<string>('updated_at')
    assert(source)
    await updateContentDocument(db, 'tenant-story', { updated_at: source, changes: { visibility: 'unlisted' } })
    assert.deepEqual((await readPublicArticleCollection(db, env, 'tenant', 'blog', 'th')).posts, [])
    assert.deepEqual(await searchPublicResources(db, 'tenant-story', { surface: 'tenant_blog', organizationId: 'tenant' }), [])
    await disableOrganizationLanguage(createDb(db), { organizationId: 'tenant', locale: 'th' })
    assert.equal(await resolvePublicPageIdentity(env, createDb(db), { ...identityInput, pagePath: '/th/locations/branch/experiences' }), null)
    await disableOrganizationLanguage(createDb(db), { organizationId: 'other', locale: 'th' })
    const jsonLookingNavigation = parseSiteNavigation({ header: [{ label: '[2026]', target: { path: '/about' } }] })
    assert.equal((await updateOrganizationSettingsFields(db, env, 'other', {
      navigation: jsonLookingNavigation, expected_navigation_revision: siteNavigationRevision(null),
    }, 'discovery-owner')).status, 200)
    const otherTranslation = { organizationId: 'other', resourceType: 'organization', resourceId: 'other', locale: 'th', userId: 'discovery-owner' }
    await putResourceLocalization(env, createDb(db), { ...otherTranslation, values: { name: 'Translated business' } })
    const progressPlan = prepareOrganizationLocalizationProgress('other')
    const incomplete = progressPlan.read(await executeBatch(db, progressPlan.queries), 'other', ['th'])[0]!
    assert.deepEqual(incomplete.opportunities.find(item => item.id === 'brand'), {
      id: 'brand', label: 'Brand', completed: 1, total: 2,
      path: '/dashboard/other/website/brand?editMode=translations&locale=th',
    })
    await putResourceLocalization(env, createDb(db), { ...otherTranslation, values: {
      name: 'Translated business', navigation: { '[2026]': 'Year 2026' },
    } })
    const completed = progressPlan.read(await executeBatch(db, progressPlan.queries), 'other', ['th'])[0]!
    assert.equal(completed.opportunities.find(item => item.id === 'brand'), undefined)
    assert.equal(completed.total, incomplete.total)
    assert.equal(completed.completed, incomplete.completed + 1)
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, [])
  } finally {
    await runtime.dispose()
  }
})
