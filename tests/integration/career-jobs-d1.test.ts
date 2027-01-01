import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { HTTPError } from 'nitro'
import {
  createCareerJob,
  getCareerJob,
  getPublishedCareerJob,
  listCareerJobs,
  updateCareerJob,
} from '../../server/domain/career-jobs.ts'
import { applySchema } from './support/schema.ts'

const jobInput = {
  slug: 'staff-attorney',
  title: 'Staff Attorney',
  summary: 'Join our legal team.',
  location: 'Durham, NC',
  employment_type: 'full_time',
  workplace_type: 'hybrid',
  description: 'Represent clients and support the legal team.',
}

test('career jobs are tenant-scoped and move through draft, published and closed states', async () => {
  const miniflare = new Miniflare({ workers: [{ config: {
    name: 'career-jobs-test', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': {
      type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }',
    } } }, env: { DB: { type: 'd1' } },
  } }] })
  try {
    const db = await miniflare.getD1Database('DB')
    await applySchema(db)
    for (const id of ['one', 'two']) {
      await db.prepare('INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES (?, ?, ?, ?, \'USD\', \'UTC\')')
        .bind(id, id, id, id).run()
    }

    const draft = await createCareerJob(db, { organizationId: 'one', job: jobInput })
    assert.equal(draft.status, 'draft')
    assert.equal(draft.published_at, null)
    assert.deepEqual(await listCareerJobs(db, 'one', { publicOnly: true }), [])
    assert.equal(await getPublishedCareerJob(db, { organizationId: 'one', slug: jobInput.slug }), null)

    const otherTenant = await createCareerJob(db, { organizationId: 'two', job: jobInput })
    assert.equal(otherTenant.slug, draft.slug)
    const persistedOtherTenant = await getCareerJob(db, { organizationId: 'two', jobId: otherTenant.id })
    assert.equal(persistedOtherTenant?.slug, jobInput.slug)
    assert.equal(persistedOtherTenant?.organization_id, 'two')
    assert.equal(await getCareerJob(db, { organizationId: 'two', jobId: draft.id }), null)
    await assert.rejects(createCareerJob(db, { organizationId: 'one', job: jobInput }), (error: unknown) =>
      error instanceof HTTPError && error.statusCode === 409)

    const edited = await updateCareerJob(db, {
      organizationId: 'one',
      jobId: draft.id,
      updatedAt: draft.updated_at,
      job: { ...jobInput, title: 'Senior Staff Attorney' },
    })
    assert.equal(edited.title, 'Senior Staff Attorney')
    assert.equal((await getCareerJob(db, { organizationId: 'one', jobId: draft.id }))?.title, 'Senior Staff Attorney')
    await assert.rejects(updateCareerJob(db, {
      organizationId: 'one',
      jobId: draft.id,
      updatedAt: draft.updated_at,
      job: jobInput,
    }), (error: unknown) => error instanceof HTTPError && error.statusCode === 409)
    const afterStaleEdit = await getCareerJob(db, { organizationId: 'one', jobId: draft.id })
    assert.equal(afterStaleEdit?.title, edited.title)
    assert.equal(afterStaleEdit?.updated_at, edited.updated_at)
    await assert.rejects(updateCareerJob(db, {
      organizationId: 'one', jobId: draft.id, updatedAt: edited.updated_at, status: 'closed',
    }), (error: unknown) => error instanceof HTTPError && error.statusCode === 409)
    const afterInvalidClose = await getCareerJob(db, { organizationId: 'one', jobId: draft.id })
    assert.equal(afterInvalidClose?.status, 'draft')
    assert.equal(afterInvalidClose?.updated_at, edited.updated_at)

    const published = await updateCareerJob(db, {
      organizationId: 'one', jobId: draft.id, updatedAt: edited.updated_at, status: 'published',
    })
    assert.ok(published.published_at)
    assert.equal((await getPublishedCareerJob(db, { organizationId: 'one', slug: jobInput.slug }))?.id, draft.id)
    assert.deepEqual((await listCareerJobs(db, 'one', { publicOnly: true })).map(job => job.id), [draft.id])

    const closed = await updateCareerJob(db, {
      organizationId: 'one', jobId: draft.id, updatedAt: published.updated_at, status: 'closed',
    })
    assert.ok(closed.closed_at)
    // Publishing and closing each move the site's kept pages on; the draft's edits and refused saves did not.
    const recorded = await db.prepare("SELECT count(*) AS n FROM public_resource_cache_invalidations WHERE organization_id = 'one'").first<number>('n')
    assert.equal(recorded, 2)
    assert.equal(await getPublishedCareerJob(db, { organizationId: 'one', slug: jobInput.slug }), null)
    assert.deepEqual(await listCareerJobs(db, 'one', { publicOnly: true }), [])

    const reopened = await updateCareerJob(db, {
      organizationId: 'one', jobId: draft.id, updatedAt: closed.updated_at, status: 'published',
    })
    assert.equal(reopened.closed_at, null)
    assert.equal(reopened.published_at, published.published_at)
    const persistedReopened = await getPublishedCareerJob(db, { organizationId: 'one', slug: jobInput.slug })
    assert.equal(persistedReopened?.id, draft.id)
    assert.equal(persistedReopened?.closed_at, null)
    assert.equal(persistedReopened?.published_at, published.published_at)

    const remoteDraft = await createCareerJob(db, {
      organizationId: 'one',
      job: { ...jobInput, slug: 'remote-attorney', location: null, workplace_type: 'remote' },
    })
    await assert.rejects(updateCareerJob(db, {
      organizationId: 'one', jobId: remoteDraft.id, updatedAt: remoteDraft.updated_at, status: 'published',
    }), (error: unknown) => error instanceof HTTPError && error.statusCode === 400)
    const remoteReady = await updateCareerJob(db, {
      organizationId: 'one',
      jobId: remoteDraft.id,
      updatedAt: remoteDraft.updated_at,
      job: { ...jobInput, slug: 'remote-attorney', location: null, workplace_type: 'remote', applicant_country: 'United States' },
    })
    const remotePublished = await updateCareerJob(db, {
      organizationId: 'one', jobId: remoteReady.id, updatedAt: remoteReady.updated_at, status: 'published',
    })
    assert.equal(remotePublished.applicant_country, 'United States')

    await db.prepare('UPDATE career_jobs SET updated_at = ? WHERE organization_id = ? AND id = ?')
      .bind('2099-12-31T23:59:59.999Z', 'one', draft.id).run()
    const futureDated = await getCareerJob(db, { organizationId: 'one', jobId: draft.id })
    assert.ok(futureDated)
    const monotonicEdit = await updateCareerJob(db, {
      organizationId: 'one',
      jobId: draft.id,
      updatedAt: futureDated.updated_at,
      job: { ...jobInput, title: 'Monotonic Staff Attorney' },
    })
    assert.equal(monotonicEdit.updated_at, '2100-01-01T00:00:00.000Z')
    await assert.rejects(updateCareerJob(db, {
      organizationId: 'one', jobId: draft.id, updatedAt: futureDated.updated_at, status: 'closed',
    }), (error: unknown) => error instanceof HTTPError && error.statusCode === 409)
    const monotonicClose = await updateCareerJob(db, {
      organizationId: 'one', jobId: draft.id, updatedAt: monotonicEdit.updated_at, status: 'closed',
    })
    const persistedMonotonicClose = await getCareerJob(db, { organizationId: 'one', jobId: draft.id })
    assert.equal(monotonicClose.updated_at, '2100-01-01T00:00:00.001Z')
    assert.equal(persistedMonotonicClose?.status, 'closed')
    assert.equal(persistedMonotonicClose?.updated_at, '2100-01-01T00:00:00.001Z')
  } finally {
    await miniflare.dispose()
  }
})
