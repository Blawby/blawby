import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { HTTPError } from 'nitro'
import { queryFirst } from '../../server/db/index.ts'
import { createContentDocumentWithBlocks } from '../../server/utils/content/documents.ts'
import { updateBlogPost } from '../../server/utils/content/publishing.ts'
import { updateTenantPage } from '../../server/utils/content/pages.ts'
import { createRedirects, deleteRedirect, listRedirects } from '../../server/utils/content/redirects.ts'
import { publicTenantRedirectQuery, type PublicTenantRedirect } from '../../server/utils/public-redirects.ts'
import { applySchema } from './support/schema.ts'

const claims = [{ pattern: '/contact', subtree: false }, { pattern: '/blog/:slug()', subtree: false }]

test('redirects are written all or none, refused where they could not run, and served until deleted', async () => {
  const miniflare = new Miniflare({ workers: [{ config: {
    name: 'redirects-test', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': {
      type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }',
    } } }, env: { DB: { type: 'd1' } },
  } }] })
  try {
    const db = await miniflare.getD1Database('DB')
    await applySchema(db)
    await db.prepare("INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES ('site', 'Site', 'site', 'site', 'USD', 'UTC')").run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('site-en', 'site', 'en', 1, 'published'), ('site-th', 'site', 'th', 0, 'published')").run()
    await createContentDocumentWithBlocks(db, { id: 'about', organizationId: 'site', kind: 'page', rowRole: 'root', locale: 'en', title: 'About', path: '/about', metadata: { page_type: 'custom', recipe: null } },
      [{ id: 'about-body', type: 'markdown', data: { markdown: 'About', editor_mode: 'rich' } }])
    await createContentDocumentWithBlocks(db, { id: 'post', organizationId: 'site', kind: 'article', rowRole: 'root', locale: 'en', title: 'Live post', slug: 'live-post',
      status: 'published', publishedAt: '2026-01-01T00:00:00.000Z', visibility: 'listed', metadata: { collection: 'blog' } },
    [{ id: 'post-body', type: 'markdown', data: { markdown: 'Post', editor_mode: 'rich' } }])
    const create = (redirects: unknown) => createRedirects(db, { organizationId: 'site', redirects, claims })
    const count = async () => (await queryFirst<{ n: number }>(db, "SELECT count(*) AS n FROM organization_redirects WHERE organization_id = 'site'", []))?.n
    const refused = async (redirects: unknown, statusCode: number, message: RegExp) => {
      await assert.rejects(create(redirects), (error: unknown) => {
        assert(error instanceof HTTPError, String(error))
        assert.equal(error.statusCode, statusCode)
        assert.match(error.message, message)
        return true
      })
    }
    const served = (path: string) => {
      const { query, params } = publicTenantRedirectQuery('site', path)
      return queryFirst<PublicTenantRedirect>(db, query, params)
    }

    const slugs = ['bull-city', 'dentech', 'fiveable', 'gumball', 'lemonape', 'crypto', 'phuntoken', 'us-express', 'vkirirom', 'volkswagen', 'yearlyco']
    const batch = [
      { from_path: '/portfolio', to_path: '/blog/category/case-studies' },
      ...slugs.map(slug => ({ from_path: `/portfolio/${slug}`, to_path: `/blog/${slug}` })),
      { from_path: '/thank-you/', to_path: '/contact/confirmed' },
      { from_path: '/old-offer', to_path: '/blog', status_code: 302 },
      { from_path: '/retired', behavior: 'gone' },
    ]
    assert.equal(batch.length, 15)

    // One bad row refuses the whole batch, naming the row and the reason.
    await refused([...batch.slice(0, 14), { from_path: '/about', to_path: '/blog' }], 409, /redirects\[14\]\.from_path \/about is the page "About"/)
    assert.equal(await count(), 0)

    await refused([{ from_path: 'portfolio', to_path: '/blog' }], 400, /redirects\[0\]\.from_path must be a path on this site/)
    await refused([{ from_path: '/', to_path: '/blog' }], 400, /from_path cannot be the home page/)
    await refused([{ from_path: '/a?x=1', to_path: '/blog' }], 400, /from_path may not contain a query string/)
    await refused([{ from_path: '/a#top', to_path: '/blog' }], 400, /from_path may not contain a query string or fragment/)
    await refused([{ from_path: '/a', to_path: 'https://example.com/' }], 400, /to_path must be a path on this site/)
    await refused([{ from_path: '/a', to_path: '//example.com' }], 400, /to_path must be a path on this site/)
    await refused([{ from_path: '/a' }], 400, /to_path is required/)
    await refused([{ from_path: '/a/', to_path: '/a' }], 400, /to_path must differ from from_path/)
    await refused([{ from_path: '/legacy', to_path: '/x/../legacy' }], 400, /to_path must differ from from_path/)
    await refused([{ from_path: '/a', to_path: '/b', status_code: 303 }], 400, /status_code must be 301, 302, 307 or 308/)
    await refused([{ from_path: '/a', to_path: '/b', behavior: 'noindex' }], 400, /behavior must be redirect or gone/)
    await refused([{ from_path: '/a', to_path: '/b', behavior: 'gone' }], 400, /to_path must be omitted when behavior is gone/)
    await refused([{ from_path: '/blog/live-post', to_path: '/b' }], 409, /is the published article "Live post"/)
    await refused([{ from_path: '/contact', to_path: '/b' }], 409, /is served by a built-in page/)
    await refused([{ from_path: '/careers', to_path: '/b' }], 409, /is reserved for Careers listings/)
    await refused([{ from_path: '/careers/staff-attorney', to_path: '/b' }], 409, /is reserved for Careers listings/)
    await refused([{ from_path: '/a', to_path: '/b' }, { from_path: '/b', to_path: '/c' }], 409, /redirects\[0\]\.to_path \/b is itself redirected/)
    await refused([{ from_path: '/a', to_path: '/b' }, { from_path: '/a', to_path: '/c' }], 409, /redirects\[1\]\.from_path \/a appears twice/)
    await refused([], 400, /1 to 100 rows/)
    assert.equal(await count(), 0, 'no refused batch wrote a row')

    const created = await create(batch)
    assert.equal(created.length, 15)
    assert.equal(await count(), 15)
    const saved = await queryFirst(db, "SELECT from_path, to_path, status_code, behavior, locale, source FROM organization_redirects WHERE organization_id = 'site' AND from_path = '/thank-you'", [])
    assert.deepEqual({ ...saved }, { from_path: '/thank-you', to_path: '/contact/confirmed', status_code: 301, behavior: 'redirect', locale: 'en', source: 'manual' })
    const unicode = await create([{ from_path: '/café', to_path: '/blog' }])
    assert.equal(unicode[0]!.from_path, '/caf%C3%A9', 'stored as a request pathname arrives')
    assert.deepEqual({ ...await served(new URL('https://site.test/café').pathname) }, { toPath: '/blog', statusCode: 301, behavior: 'redirect' })
    await deleteRedirect(db, { organizationId: 'site', redirectId: unicode[0]!.id })

    // Read back through the query the middleware serves from.
    assert.deepEqual({ ...await served('/portfolio/dentech') }, { toPath: '/blog/dentech', statusCode: 301, behavior: 'redirect' })
    assert.deepEqual({ ...await served('/retired') }, { toPath: null, statusCode: 301, behavior: 'gone' })

    await refused([{ from_path: '/portfolio', to_path: '/blog' }], 409, /from_path \/portfolio already has a redirect/)
    await refused([{ from_path: '/x', to_path: '/portfolio/dentech' }], 409, /to_path \/portfolio\/dentech is itself redirected/)
    await refused([{ from_path: '/blog/dentech', to_path: '/b' }], 409, /is served by a built-in page/)
    await refused([{ from_path: '/contact/confirmed', to_path: '/b' }], 409, /is where another redirect points/)

    const listed = await listRedirects(db, 'site')
    assert.equal(listed.length, 15)
    const dentech = listed.find(row => row.from_path === '/portfolio/dentech')!
    assert.deepEqual(await deleteRedirect(db, { organizationId: 'site', redirectId: dentech.id }), { id: dentech.id, from_path: '/portfolio/dentech' })
    assert.equal(await served('/portfolio/dentech'), null, 'a deleted redirect stops being served')
    const remaining = await listRedirects(db, 'site')
    await assert.rejects(deleteRedirect(db, { organizationId: 'site', redirectId: dentech.id }), (error: unknown) => error instanceof HTTPError && error.statusCode === 404)
    assert.deepEqual(await listRedirects(db, 'site'), remaining, 'a refused delete changes nothing')
    assert.equal(remaining.length, 14)
    assert.equal((await queryFirst<{ n: number }>(db, "SELECT count(*) AS n FROM public_resource_cache_invalidations WHERE organization_id = 'site' AND reason IN ('redirects_created', 'redirect_deleted')", []))?.n, 4)

    // Localized redirects are stored under their locale prefix and served by publicTenantRedirectQuery.
    const localized = await create([{ from_path: '/th/legacy', to_path: '/th/blog' }])
    assert.equal(localized[0]!.locale, 'th')
    assert.deepEqual({ ...await served('/th/legacy') }, { toPath: '/th/blog', statusCode: 301, behavior: 'redirect' })
    await deleteRedirect(db, { organizationId: 'site', redirectId: localized[0]!.id })

    // Renaming a published article's slug creates a 301 redirect and collapses chains on a second rename.
    const env = { BETTER_AUTH_URL: 'https://blawby.com', PREVIEW_SECRET: 'test-preview-secret' } as never
    await updateBlogPost(db, 'post', { slug: 'renamed-post' }, 'site', null, env)
    assert.deepEqual({ ...await served('/blog/live-post') }, { toPath: '/blog/renamed-post', statusCode: 301, behavior: 'redirect' })
    await updateBlogPost(db, 'post', { slug: 'final-post' }, 'site', null, env)
    assert.deepEqual({ ...await served('/blog/live-post') }, { toPath: '/blog/final-post', statusCode: 301, behavior: 'redirect' })
    assert.deepEqual({ ...await served('/blog/renamed-post') }, { toPath: '/blog/final-post', statusCode: 301, behavior: 'redirect' })

    // Renaming a custom page's path creates a 301 redirect from the old path.
    await createContentDocumentWithBlocks(db, { id: 'custom', organizationId: 'site', kind: 'page', rowRole: 'root', locale: 'en', title: 'Custom', path: '/old-custom', metadata: { page_type: 'custom', recipe: null } },
      [{ id: 'custom-body', type: 'markdown', data: { markdown: 'Custom', editor_mode: 'rich' } }])
    const customRow = await queryFirst<{ updated_at: string }>(db, "SELECT updated_at FROM content_documents WHERE id = 'custom'", [])
    await updateTenantPage(db, 'custom', { userId: null, scope: { organizationId: 'site' }, env, data: { path: '/new-custom', title: 'Custom', summary: null, page_type: 'custom', recipe: null, sort_order: 1, blocks: [{ id: 'custom-body', type: 'markdown', data: { markdown: 'Custom', editor_mode: 'rich' } }], updated_at: customRow!.updated_at } })
    assert.deepEqual({ ...await served('/old-custom') }, { toPath: '/new-custom', statusCode: 301, behavior: 'redirect' })
  } finally {
    await miniflare.dispose()
  }
})
