import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Miniflare } from 'miniflare'

import { purgePublicResourceCacheNow } from '../../server/utils/public-resource-cache.ts'
import { keepSteadyHtml, PUBLIC_CACHE_REVISION_SQL } from '../../server/utils/edge-cache.ts'
import { createContentDocumentWithBlocks } from '../../server/utils/content/documents.ts'
import { articleCategoryMembershipQuery, createArticleCategory } from '../../server/utils/content/article-categories.ts'
import { getBlogPost, listBlogPosts, updateBlogLifecycle, updateBlogPost } from '../../server/utils/content/publishing.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { bindDatabaseEvents } from '../../server/db/index.ts'
import { RETENTION_HUB, runDueBusinessWork } from '../../server/domain/due-business-work.ts'
import { cancelScheduledPublication, listScheduledPublications, runScheduledPublications } from '../../server/domain/scheduled-publications.ts'
import { captureEvents } from './support/events.ts'
import { applySchema } from './support/schema.ts'

async function migratedCacheD1(context: TestContext) {
  const miniflare = new Miniflare({
    workers: [{
      config: {
        name: 'public-resource-cache-test',
        compatibilityDate: '2024-11-01',
        manifest: {
          mainModule: 'index.mjs',
          modules: {
            'index.mjs': {
              type: 'esm',
              contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }',
            },
          },
        },
        exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
        env: {
          DB: { type: 'd1' },
          ORGANIZATION_CACHE: { type: 'kv' },
          GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'public-resource-cache-test', exportName: 'Hub' },
        },
      },
    }],
  })
  context.after(() => miniflare.dispose())
  const db = await miniflare.getD1Database('DB')
  const kv = await miniflare.getKVNamespace('ORGANIZATION_CACHE')
  await applySchema(db)
  await db.prepare("INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES ('org', 'Org', 'org', 'org', 'USD', 'UTC')").run()
  await db.prepare("INSERT INTO organization (id, name, slug, subdomain, theme_id, default_currency, timezone) VALUES ('platform', 'Platform', 'platform', 'platform', 'blawby-theme-v1', 'USD', 'UTC')").run()
  const { GUEST_INBOX_HUBS: hubs } = await miniflare.getBindings<{ GUEST_INBOX_HUBS: DurableObjectNamespace }>()
  return { db, kv, hubs }
}

async function insertInvalidation(
  db: D1Database,
  input: { id: string; createdAt: string },
) {
  await db.prepare(`
    INSERT INTO public_resource_cache_invalidations
      (id, organization_id, reason, status, processed_at, created_at)
    VALUES (?, 'org', 'test', 'processed', ?, ?)
  `).bind(input.id, input.createdAt, input.createdAt).run()
}

test('article evidence attributes meaningful persisted changes and excludes unchanged or rejected writes', async (t) => {
  const { db } = await migratedCacheD1(t)
  await db.prepare("INSERT INTO user (id, name, email) VALUES ('author', 'Author', 'author@example.test'), ('editor', 'Editor', 'editor@example.test')").run()
  await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('platform-en', 'platform', 'en', 1, 'published')").run()
  const env = { DB: db, BETTER_AUTH_SECRET: 'article-evidence-proof-secret-long-enough', BETTER_AUTH_URL: 'https://proof.example',
    STRIPE_SECRET_KEY: 'sk_test_no_provider_requests', PREVIEW_SECRET: 'article-preview-proof-secret',
    NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example' } as CloudflareEnv
  const category = await createArticleCategory(db, { organizationId: 'platform', collection: 'blog', name: 'News', actorId: 'author' })
  const { document } = await createContentDocumentWithBlocks(db, {
    id: 'evidence-article', organizationId: 'platform', kind: 'article', rowRole: 'root', locale: 'en',
    title: 'Original', slug: 'evidence-article', status: 'draft', visibility: 'listed', createdBy: 'author', metadata: { collection: 'blog' },
  }, [{ id: 'evidence-body', type: 'markdown', data: { markdown: 'Useful copy', editor_mode: 'rich' } }], {
    additionalQueriesAfter: [await articleCategoryMembershipQuery(db, { organizationId: 'platform', collection: 'blog', articleId: 'evidence-article', categoryId: category.id })],
  })
  const originalBlockRevision = await db.prepare("SELECT updated_at FROM content_blocks WHERE id = 'evidence-body'").first('updated_at')
  const unchanged = await updateBlogPost(db, document.id, { updated_at: document.updated_at, title: 'Original',
    excerpt: null, visibility: 'listed', seo_keywords: null, collection: 'blog', category_id: category.id,
    blocks: [{ id: 'evidence-body', type: 'markdown', data: { editor_mode: 'rich', markdown: 'Useful copy' } }],
  }, 'platform', 'editor', env)
  assert.equal(unchanged.changed, false)
  assert.equal(await db.prepare('SELECT updated_at FROM content_documents WHERE id = ?').bind(document.id).first('updated_at'), document.updated_at)
  assert.equal(await db.prepare("SELECT updated_at FROM content_blocks WHERE id = 'evidence-body'").first('updated_at'), originalBlockRevision)
  assert.equal(await db.prepare("SELECT count(*) FROM activity_entries WHERE event_name = 'article.updated'").first('count(*)'), 0)

  const edited = await updateBlogPost(db, document.id, { title: 'Revised', updated_at: document.updated_at }, 'platform', 'editor', env)
  assert.equal(edited.changed, true)
  const stored = await db.prepare('SELECT title, updated_at, updated_by, created_by FROM content_documents WHERE id = ?').bind(document.id).first<{ title: string; updated_at: string; updated_by: string; created_by: string }>()
  assert.equal(stored?.title, 'Revised')
  assert.equal(stored?.updated_by, 'editor')
  assert.equal(stored?.created_by, 'author')
  assert.notEqual(stored?.updated_at, document.updated_at)
  const edits = (await db.prepare("SELECT id, actor_user_id, payload_json FROM activity_entries WHERE event_name = 'article.updated'").all<{ id: string; actor_user_id: string; payload_json: string }>()).results
  assert.equal(edits.length, 1)
  assert.equal(edits[0]?.actor_user_id, 'editor')
  assert.deepEqual(JSON.parse(edits[0]!.payload_json).metadata, {
    changed_fields: ['title'], evidence_basis: 'persisted_change', public_visibility: 'unverified',
  })
  await assert.rejects(updateBlogPost(db, document.id, { title: 'Revised', updated_at: document.updated_at }, 'platform', 'editor', env), { statusCode: 409 })
  const repeated = await updateBlogPost(db, document.id, { title: 'Revised', updated_at: stored!.updated_at }, 'platform', 'editor', env)
  assert.equal(repeated.changed, false)
  assert.equal(await db.prepare("SELECT count(*) FROM activity_entries WHERE event_name = 'article.updated'").first('count(*)'), 1)

  await db.prepare("CREATE TRIGGER reject_article_evidence BEFORE INSERT ON activity_entries WHEN NEW.event_name = 'article.updated' BEGIN SELECT RAISE(ABORT, 'reject evidence'); END").run()
  await assert.rejects(updateBlogPost(db, document.id, { title: 'Must roll back', updated_at: stored!.updated_at }, 'platform', 'editor', env), /reject evidence/)
  assert.equal(await db.prepare('SELECT title FROM content_documents WHERE id = ?').bind(document.id).first('title'), 'Revised')

  const publication = await updateBlogLifecycle(db, document.id, { updated_at: stored!.updated_at }, 'platform', 'editor')
  assert.equal(publication.changed, true)
  assert.equal((await updateBlogLifecycle(db, document.id, { updated_at: stored!.updated_at }, 'platform', 'author')).changed, false)
  const published = (await db.prepare("SELECT id, actor_user_id, payload_json FROM activity_entries WHERE event_name = 'article.published'").all<{ id: string; actor_user_id: string; payload_json: string }>()).results
  assert.equal(published.length, 1)
  assert.equal(published[0]?.actor_user_id, 'editor')
  assert.deepEqual(JSON.parse(published[0]!.payload_json).afterState, {
    status: 'published', published_at: publication.published_at, updated_at: publication.updated_at,
  })
  assert.equal(await db.prepare('SELECT status FROM content_documents WHERE id = ?').bind(document.id).first('status'), 'published')
})

test('an article date is either its public date or its pending publication deadline', async t => {
  const { db, hubs } = await migratedCacheD1(t)
  await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('platform-en', 'platform', 'en', 1, 'published')").run()
  const env = { DB: db, GUEST_INBOX_HUBS: hubs, PREVIEW_SECRET: 'article-date-preview-proof-secret' } as CloudflareEnv
  const category = await createArticleCategory(db, { organizationId: 'platform', collection: 'blog', name: 'News', actorId: 'fixture' })
  const createDraft = async (id: string) => createContentDocumentWithBlocks(db, {
    id, organizationId: 'platform', kind: 'article', rowRole: 'root', locale: 'en',
    title: 'Dated article', slug: id, status: 'draft', visibility: 'listed', metadata: { collection: 'blog' },
  }, [{ id: `${id}-body`, type: 'markdown', data: { markdown: 'Useful copy', editor_mode: 'rich' } }], {
    additionalQueriesAfter: [await articleCategoryMembershipQuery(db, { organizationId: 'platform', collection: 'blog', articleId: id, categoryId: category.id })],
  })
  const { document: datedDraft } = await createDraft('dated-article')
  const past = '2020-01-02T08:30:00.000Z'
  await updateBlogPost(db, datedDraft.id, { published_at: past, updated_at: datedDraft.updated_at }, 'platform', null, env)
  const dated = await getBlogPost(db, datedDraft.id, 'platform', env)
  assert.deepEqual([dated.status, dated.published, dated.published_at], ['draft', false, past])
  await updateBlogLifecycle(db, datedDraft.id, { updated_at: dated.updated_at }, 'platform', null)
  const published = await getBlogPost(db, datedDraft.id, 'platform', env)
  assert.deepEqual([published.status, published.published, published.published_at], ['published', true, past])
  await updateBlogPost(db, datedDraft.id, { excerpt: 'Revision' }, 'platform', null, env)
  const edited = await getBlogPost(db, datedDraft.id, 'platform', env)
  assert.deepEqual([edited.status, edited.published, edited.published_at, edited.excerpt], ['published', true, past, 'Revision'])

  const first = new Date(Date.now() + 120_000).toISOString()
  const later = new Date(Date.parse(first) + 120_000).toISOString()
  await assert.rejects(updateBlogPost(db, datedDraft.id, { published_at: first, updated_at: edited.updated_at }, 'platform', null, env),
    /Only a draft can take a future publication date/)
  const stillLive = await getBlogPost(db, datedDraft.id, 'platform', env)
  assert.deepEqual([stillLive.published, stillLive.published_at, stillLive.updated_at], [true, past, edited.updated_at])
  const { document } = await createDraft('scheduled-article')
  const scheduled = await updateBlogPost(db, document.id, { published_at: first, updated_at: document.updated_at }, 'platform', null, env)
  assert.equal(scheduled.post.published, false)
  assert.equal((await listScheduledPublications(env, 'platform'))[0]?.published_at, first)
  for (const status of ['scheduled', 'draft', 'published']) {
    const { posts } = await listBlogPosts(db, 'platform', status, env, { limit: 10, offset: 0 }, { resource: 'blog' })
    assert.deepEqual(posts.filter(post => post.id === document.id).map(post => [post.status, post.published_at]), status === 'scheduled' ? [['scheduled', first]] : [])
  }
  await assert.rejects(updateBlogPost(db, document.id, { published_at: later, updated_at: document.updated_at }, 'platform', null, env), { status: 409 })
  const unchanged = await getBlogPost(db, document.id, 'platform', env)
  assert.deepEqual([unchanged.status, unchanged.published_at, unchanged.updated_at], ['scheduled', first, scheduled.post.updated_at])
  await updateBlogPost(db, document.id, { published_at: later, updated_at: unchanged.updated_at }, 'platform', null, env)
  assert.equal(await runScheduledPublications(env, 'platform', Date.parse(first)), Date.parse(later))
  const pending = await getBlogPost(db, document.id, 'platform', env)
  assert.equal(pending.status, 'scheduled')
  await cancelScheduledPublication(env, 'platform', document.id, pending.updated_at)
  assert.equal(await runScheduledPublications(env, 'platform', Date.parse(later)), null)
  const cancelled = await getBlogPost(db, document.id, 'platform', env)
  assert.equal(cancelled.publication_schedule?.status, 'cancelled')
  assert.equal(cancelled.published, false)

  await updateBlogPost(db, document.id, { published_at: first, updated_at: cancelled.updated_at }, 'platform', null, env)
  assert.equal((await getBlogPost(db, document.id, 'platform', env)).publication_schedule?.published_at, first)
  assert.equal(await runScheduledPublications(env, 'platform', Date.parse(first) - 1), Date.parse(first))
  assert.equal(await runScheduledPublications(env, 'platform', Date.parse(first)), null)
  assert.equal(await runScheduledPublications(env, 'platform', Date.parse(first)), null)
  const live = await getBlogPost(db, document.id, 'platform', env)
  assert.equal(live.published, true)
  assert.equal(live.published_at, first)
  assert.equal(await db.prepare("SELECT count(*) AS total FROM activity_entries WHERE event_name = 'article.published' AND json_extract(payload_json, '$.afterState.published_at') = ?").bind(first).first('total'), 1)

  const { document: immediateDraft } = await createDraft('immediate-article')
  const immediateSchedule = await updateBlogPost(db, immediateDraft.id, { published_at: later, updated_at: immediateDraft.updated_at }, 'platform', null, env)
  await updateBlogPost(db, immediateDraft.id, { status: 'published', updated_at: immediateSchedule.post.updated_at }, 'platform', null, env)
  const immediate = await getBlogPost(db, immediateDraft.id, 'platform', env)
  assert.equal(immediate.status, 'published')
  assert.ok(immediate.published_at! < first)
  assert.equal((await listScheduledPublications(env, 'platform')).length, 0)

  const { document: failingDraft } = await createDraft('failing-article')
  const lastSchedule = await updateBlogPost(db, failingDraft.id, { published_at: later, updated_at: failingDraft.updated_at }, 'platform', null, env)
  await updateBlogPost(db, failingDraft.id, { updated_at: lastSchedule.post.updated_at,
    blocks: [{ id: 'failing-article-body', type: 'markdown', data: { markdown: '', editor_mode: 'rich' } }] }, 'platform', null, env)
  assert.equal(await runScheduledPublications(env, 'platform', Date.parse(later)), null)
  const failed = await getBlogPost(db, failingDraft.id, 'platform', env)
  assert.equal(failed.publication_schedule?.status, 'failed')
  await updateBlogPost(db, failingDraft.id, { published_at: null, updated_at: failed.updated_at }, 'platform', null, env)
  const cleared = await getBlogPost(db, failingDraft.id, 'platform', env)
  assert.equal(cleared.published_at, null)
  assert.equal(cleared.publication_schedule?.published_at, later)
})

test('the retention alarm expires old site revisions', async (t) => {
  const { db } = await migratedCacheD1(t)
  const now = new Date('2026-09-05T12:00:00.000Z')
  await insertInvalidation(db, { id: 'old', createdAt: '2026-08-01T00:00:00.000Z' })
  await insertInvalidation(db, { id: 'changed', createdAt: '2026-09-05T11:00:00.000Z' })
  const result = await runDueBusinessWork({ DB: db } as CloudflareEnv, RETENTION_HUB, 'retention', now.getTime())
  assert.equal(result.next, Date.parse('2026-09-13T00:00:00.000Z'))
  const kept = await db.prepare('SELECT id FROM public_resource_cache_invalidations ORDER BY id').all<{ id: string }>()
  assert.deepEqual(kept.results, [{ id: 'changed' }])
})


test('an organization write moves only its own cache revision, with no queue send', async (t) => {
  const { db, hubs } = await migratedCacheD1(t)
  await db.prepare("INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES ('changed', 'Changed', 'changed', 'changed', 'USD', 'UTC')").run()
  await insertInvalidation(db, { id: 'other-org', createdAt: '2026-01-01T00:00:00.000Z' })
  const revision = (organization: string) => db.prepare(`SELECT ${PUBLIC_CACHE_REVISION_SQL} AS revision FROM organization o WHERE o.id = ?`).bind(organization).first<string | null>('revision')
  const queue = captureEvents()
  const env = { DB: db, GUEST_INBOX_HUBS: hubs, EVENTS: queue.binding, ZARAZ_ANALYTICS: 'absent' } as CloudflareEnv
  bindDatabaseEvents(db, env)
  await purgePublicResourceCacheNow(env, 'changed')
  const first = await revision('changed')
  assert.ok(first)
  await purgePublicResourceCacheNow(env, 'changed')
  assert.notEqual(await revision('changed'), first)
  assert.equal(await revision('org'), 'other-org')
  assert.equal(queue.pending.length, 0)
})

test('a page kept for a day ends at the next price, session or local day, and never on a site with homes', async (t) => {
  const { db } = await migratedCacheD1(t)
  const kept = async (now: string) => {
    const event = { context: {} as { publicHtmlSteady?: boolean; publicHtmlUntil?: number } }
    await keepSteadyHtml(event as never, db, { id: 'org', timezone: 'Asia/Bangkok' }, new Date(now))
    return event.context.publicHtmlSteady ? new Date(event.context.publicHtmlUntil!).toISOString() : null
  }
  await db.prepare("INSERT INTO user (id, name, email) VALUES ('actor', 'Actor', 'actor@example.test')").run()
  assert.equal(await kept('2026-06-10T03:00:00.000Z'), '2026-06-11T03:00:00.000Z')
  await db.prepare(`INSERT INTO business_locations (id, organization_id, title, slug, timezone, status, opening_hours)
    VALUES ('place', 'org', 'Place', 'place', 'Asia/Bangkok', 'active', '{"periods":[{"open":{"day":0,"hour":0,"minute":0}}]}')`).run()
  assert.equal(await kept('2026-06-10T03:00:00.000Z'), '2026-06-10T17:00:00.000Z')
  await db.prepare("INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('class', 'org', 'experience', 'Class', 'class', 'actor', 'actor')").run()
  await db.prepare("INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, advance_notice_minutes, held_online, scheduling_mode, confirmation_mode, created_by, updated_by) VALUES ('class', 'org', 'slot', 30, 60, 0, 'business', 'instant', 'actor', 'actor')").run()
  await db.prepare("INSERT INTO product_sessions (id, organization_id, product_id, timezone, starts_at, ends_at, capacity, created_by, updated_by) VALUES ('session', 'org', 'class', 'UTC', '2026-06-10T12:00:00.000Z', '2026-06-10T12:30:00.000Z', 8, 'actor', 'actor')").run()
  assert.equal(await kept('2026-06-10T03:00:00.000Z'), '2026-06-10T11:00:00.000Z')
  assert.equal(await kept('2026-06-10T11:30:00.000Z'), '2026-06-10T17:00:00.000Z')
  // A session is bookable once it is within 500 days.
  await db.prepare("INSERT INTO product_sessions (id, organization_id, product_id, timezone, starts_at, ends_at, capacity, created_by, updated_by) VALUES ('far', 'org', 'class', 'UTC', '2027-10-23T13:00:00.000Z', '2027-10-23T13:30:00.000Z', 8, 'actor', 'actor')").run()
  assert.equal(await kept('2026-06-10T11:30:00.000Z'), '2026-06-10T13:00:00.000Z')
  await db.prepare("INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES ('seat', 'org', 'class', 'Seat', 'actor', 'actor')").run()
  await db.prepare("INSERT INTO prices (id, organization_id, product_variant_id, currency, unit_amount, valid_from_at, valid_until_at, created_by, updated_by) VALUES ('sale', 'org', 'seat', 'USD', 900, '2026-06-10T04:00:00.000Z', '2026-06-10T05:00:00.000Z', 'actor', 'actor')").run()
  assert.equal(await kept('2026-06-10T03:00:00.000Z'), '2026-06-10T04:00:00.000Z')
  assert.equal(await kept('2026-06-10T04:00:00.000Z'), '2026-06-10T05:00:00.000Z')
  await db.prepare("INSERT INTO products (id, organization_id, kind, name, slug, created_by, updated_by) VALUES ('home', 'org', 'stay', 'Home', 'home', 'actor', 'actor')").run()
  assert.equal(await kept('2026-06-10T03:00:00.000Z'), null)
})
