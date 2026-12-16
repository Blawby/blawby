import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen'
import { loginAs } from './helpers/auth'
import { seedE2e } from './seed/seed'

test('compare Catalog Worker timing on the same 64-home fixture', async ({ playwright, baseURL }) => {
  test.setTimeout(180_000)
  const candidate = new URL(baseURL!)
  const baseline = new URL(candidate)
  baseline.port = String(Number(candidate.port) + 1)

  async function fixture(origin: URL) {
    const { tenants } = await seedE2e(origin.origin, 'lodging')
    const tenant = tenants.lodging
    expect(Object.keys(tenant.products).filter(key => /^cabin-\d\d$/u.test(key))).toHaveLength(64)
    const request = await playwright.request.newContext({ baseURL: origin.origin })
    await loginAs(request, origin.origin, undefined, tenant.organizationId)
    return { request, query: { org: tenant.slug, document: 'true', pagination: 'grid' } }
  }
  const before = await fixture(baseline)
  const after = await fixture(candidate)

  async function time(worker: { request: APIRequestContext; query: Record<string, string> }) {
    const response = await worker.request.get('/api/dashboard/catalog', { params: worker.query })
    expect(response.status(), await response.text()).toBe(200)
    const doc = catalogScreenDocumentSchema.parse(await response.json())
    expect(doc.cards).toHaveLength(8)
    expect(response.headers()['x-d1-round-trip-count']).toBe('1')
    const duration = Number(response.headers()['x-total-duration-ms'])
    expect(Number.isFinite(duration)).toBe(true)
    return duration
  }
  try {
    for (const worker of [before, after, before, after]) await time(worker)
    const samples: Array<{ before: number; after: number }> = []
    for (let pair = 0; pair < 10; pair++) {
      if (pair % 2 === 0) samples.push({ before: await time(before), after: await time(after) })
      else {
        const afterMs = await time(after)
        samples.push({ before: await time(before), after: afterMs })
      }
    }
    function median(values: number[]) {
      const sorted = values.toSorted((a, b) => a - b)
      return (sorted[4]! + sorted[5]!) / 2
    }
    const timings = { samples, beforeMedianMs: median(samples.map(pair => pair.before)), afterMedianMs: median(samples.map(pair => pair.after)) }
    console.log(JSON.stringify(timings))
    mkdirSync('test-results', { recursive: true })
    writeFileSync('test-results/catalog-worker-timing.json', JSON.stringify(timings, null, 2))
  } finally {
    await Promise.all([before.request.dispose(), after.request.dispose()])
  }
})
