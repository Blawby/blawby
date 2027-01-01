import assert from 'node:assert/strict'
import test from 'node:test'
import { browserPageviewTransport, type BrowserPageview } from '../../utils/browser-pageview.ts'
import { isTrackablePath } from '../../utils/pageview-path.ts'
import { initZarazGoogleConsentMode } from '../../shared/zaraz-consent-mode.ts'

test('browserPageviewTransport dispatches landing pageviews and engagement immediately under Consent Mode v2', async (t) => {
  const zarazCalls: Array<{ event: string; params: Record<string, unknown> }> = []
  const fetchBodies: Array<Record<string, unknown>> = []

  const prevWindow = globalThis.window
  t.after(() => {
    globalThis.window = prevWindow
  })

  globalThis.window = {
    location: { origin: 'https://www.northcarolinalegalservices.org' },
    zaraz: {
      track: async (event: string, params: Record<string, unknown> = {}) => {
        zarazCalls.push({ event, params })
      },
    },
  } as unknown as Window & typeof globalThis

  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    fetchBodies.push(body)
    if (body.event_type === 'pageview') {
      return Response.json({ ok: true, ga4_delivery: { dispatch: true, event_name: 'blawby_native_pageview' } })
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
  assert.equal(zarazCalls[0]?.event, 'blawby_native_pageview')
  assert.equal(zarazCalls[0]?.params.page_location, 'https://www.northcarolinalegalservices.org/blog/iep-guide?gclid=CjwK_TEST_123')
  assert.equal(zarazCalls[0]?.params.page_referrer, 'https://www.google.com/')
  assert.ok(Number(zarazCalls[0]?.params.engagement_time_msec) >= 1)
  assert.equal(fetchBodies.some(b => b.event_type === 'ga4_delivery' && b.delivery_status === 'dispatched'), true)

  page.pageviewReady = Promise.resolve(true)
  duration(page)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(zarazCalls.some(c => c.event === 'user_engagement' && Number(c.params.engagement_time_msec) >= 5000), true)

  // A gift voucher's link carries its code in the fragment: neither the pageview nor its duration may repeat it.
  const code = 'a'.repeat(40)
  const credential: BrowserPageview = { ...page, fullPath: `/gift-vouchers?ref=email#${code}`, ga4Dispatched: false, durationSent: false }
  zarazCalls.length = fetchBodies.length = 0
  assert.equal(await deliver(Promise.resolve(true), credential), true)
  duration(credential)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(zarazCalls.map(call => call.params.page_location), Array(2).fill('https://www.northcarolinalegalservices.org/gift-vouchers?ref=email'))
  assert.equal(JSON.stringify([zarazCalls, fetchBodies]).includes(code), false)
  assert.equal(isTrackablePath('/gift-vouchers'), false)
})

test('initZarazGoogleConsentMode defaults all signals to granted and updates from kc_analytics_consent cookie', () => {
  const calls: Array<{ key: string; value: Record<string, string> }> = []
  const zaraz = { set: (key: string, value: Record<string, string>) => { calls.push({ key, value }) } }

  initZarazGoogleConsentMode(zaraz, '', 'kc_analytics_consent', 'kc_analytics')
  assert.deepEqual(calls, [{
    key: 'google_consent_default',
    value: { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' },
  }])

  calls.length = 0
  initZarazGoogleConsentMode(zaraz, `a=1; kc_analytics_consent=${encodeURIComponent('{"kc_analytics":true}')}`, 'kc_analytics_consent', 'kc_analytics')
  assert.deepEqual(calls, [
    { key: 'google_consent_default', value: { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' } },
    { key: 'google_consent_update', value: { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' } },
  ])

  calls.length = 0
  initZarazGoogleConsentMode(zaraz, `kc_analytics_consent=${encodeURIComponent('{"kc_analytics":false}')}`, 'kc_analytics_consent', 'kc_analytics')
  assert.deepEqual(calls, [
    { key: 'google_consent_default', value: { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' } },
    { key: 'google_consent_update', value: { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' } },
  ])
})
