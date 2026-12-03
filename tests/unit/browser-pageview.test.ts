import assert from 'node:assert/strict'
import test from 'node:test'
import { browserPageviewTransport, type BrowserPageview } from '../../utils/browser-pageview.ts'

test('browserPageviewTransport preserves unconsented gclid landing pageviews and replays them on consent acceptance', async (t) => {
  const listeners = new Map<string, Array<() => void>>()
  const zarazCalls: Array<{ event: string; params: Record<string, unknown> }> = []
  const fetchBodies: Array<Record<string, unknown>> = []
  const state = { consented: undefined as boolean | undefined }

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  t.after(() => {
    globalThis.window = prevWindow
    globalThis.document = prevDocument
  })

  globalThis.document = {
    cookie: '',
    addEventListener(type: string, fn: () => void) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
  } as unknown as Document

  globalThis.window = {
    location: { origin: 'https://www.northcarolinalegalservices.org' },
    zaraz: {
      consent: { getAll: () => (state.consented === undefined ? {} : { kc_analytics: state.consented }) },
      track: async (event: string, params: Record<string, unknown> = {}) => {
        zarazCalls.push({ event, params })
      },
    },
  } as unknown as Window & typeof globalThis

  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    fetchBodies.push(body)
    if (body.event_type === 'pageview') {
      return Response.json({ ok: true, ga4_delivery: { dispatch: false, status: 'no_consent_context' } })
    }
    return Response.json({ ok: true })
  })

  const { deliver, duration } = browserPageviewTransport(() => false)
  const page: BrowserPageview = {
    eventId: '11111111-1111-4111-8111-111111111111',
    path: '/blog/iep-guide',
    fullPath: '/blog/iep-guide?gclid=CjwK_TEST_123',
    enteredAt: Date.now() - 5000,
    durationSent: false,
    referrer: 'https://www.google.com/',
    pageview: { event_id: '11111111-1111-4111-8111-111111111111', event_type: 'pageview', page_path: '/blog/iep-guide' },
    pageviewReady: Promise.resolve(false),
  }

  assert.equal(await deliver(Promise.resolve(true), page), true)
  assert.equal(zarazCalls.length, 0)

  state.consented = true
  for (const fn of listeners.get('zarazConsentChoicesUpdated') ?? []) fn()
  await new Promise(resolve => setTimeout(resolve, 10))

  assert.equal(zarazCalls[0]?.event, 'blawby_native_pageview')
  assert.equal(zarazCalls[0]?.params.page_location, 'https://www.northcarolinalegalservices.org/blog/iep-guide?gclid=CjwK_TEST_123')
  assert.equal(zarazCalls[0]?.params.page_referrer, 'https://www.google.com/')
  assert.ok(Number(zarazCalls[0]?.params.engagement_time_msec) >= 1)
  assert.equal(fetchBodies.some(b => b.event_type === 'ga4_delivery' && b.delivery_status === 'dispatched'), true)

  page.pageviewReady = Promise.resolve(true)
  duration(page)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(zarazCalls.some(c => c.event === 'user_engagement' && Number(c.params.engagement_time_msec) >= 5000), true)
})
